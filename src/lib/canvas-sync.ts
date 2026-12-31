import { readAllPages } from "@/lib/read-all-pages";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  dedupeCoursework,
  getCanvasAssignments,
  getCanvasCourses,
  CanvasCourse,
  CanvasAuthError,
} from "@/lib/canvas";
import { decrypt, encrypt, V2_PREFIX } from "@/lib/crypto";
import { Database, TablesInsert, TablesUpdate } from "@/database.types";

export type CanvasSyncResult =
  | { ok: true; synced: number }
  | { ok: false; reason: "partial"; synced: number; message: string }
  | {
      ok: false;
      reason:
        | "not_connected"
        | "decrypt_failed"
        | "token_expired"
        | "connection_changed"
        | "canvas_error"
        | "db_error";
      message: string;
    };

const CONNECTION_CHANGED = {
  ok: false, reason: "connection_changed", message: "Your Canvas connection was updated. Try syncing again.",
} as const;

const ASSIGNMENT_CONFLICT = "user_id,canvas_host,canvas_course_id,canvas_assignment_id";
type AssignmentIdentity = Pick<TablesInsert<"assignments">,
  "user_id" | "canvas_host" | "canvas_course_id" | "canvas_assignment_id">;

function identityKey(row: AssignmentIdentity) {
  return JSON.stringify([row.user_id, row.canvas_host, row.canvas_course_id, row.canvas_assignment_id]);
}

type ExistingRow = AssignmentIdentity & {
  id: string;
  is_completed: boolean;
  dismissed_at: string | null;
  updated_at?: string;
  html_url?: string | null;
};

/**
 * Pure planning step for a sync run (exported for tests):
 * - `rows`: upsert payload. Dismissed records stay stored and hidden so a
 *   later Canvas sync cannot recreate them. Once done (locally or per Canvas),
 *   stays done. When Canvas is what flips an existing row to completed,
 *   updated_at is stamped — the "recently completed" page filter keys off
 *   updated_at, and sync upserts otherwise never touch it.
 */
export function buildSyncPlan(
  assignments: Awaited<ReturnType<typeof getCanvasAssignments>>["assignments"],
  existingRows: ExistingRow[],
  courseMap: Map<number, string>,
  userId: string,
  canvasHost: string,
  nowIso: string,
): { rows: TablesInsert<"assignments">[] } {
  const existingByIdentity = new Map(
    existingRows.map((r) => [identityKey(r), r])
  );

  const rows = assignments
    .flatMap(a => {
      const courseId = courseMap.get(a.canvas_course_id);
      if (!courseId) return [];
      const row = { ...a, user_id: userId, canvas_host: canvasHost, course_id: courseId };
      const existing = existingByIdentity.get(identityKey(row));
      if (existing?.dismissed_at != null) return [];
      // Canvas → completed transition: existing row was open, Canvas now
      // reports submitted. Locally-completed rows skip this — the complete
      // route already stamped updated_at for them.
      const canvasCompleted = a.is_completed && !!existing && !existing.is_completed;
      return [{
        ...row,
        is_completed: a.is_completed || !!existing?.is_completed,
        ...(canvasCompleted ? { updated_at: nowIso } : {}),
      }];
    });
  return { rows: dedupeCoursework(rows) };
}

/**
 * PostgREST bulk upserts insert the union of payload keys and fill keys
 * missing from a row with NULL — not the column default — so one row
 * stamped with updated_at poisons every unstamped row in the same batch
 * (NOT NULL violation kills the whole sync). Send uniform-key batches.
 */
export function partitionForUpsert(rows: TablesInsert<"assignments">[]) {
  const stamped = rows.filter((r) => r.updated_at !== undefined);
  const plain = rows.filter((r) => r.updated_at === undefined);
  return [stamped, plain] as const;
}

/**
 * Sync one user's Canvas assignments into the DB.
 *
 * Shared by /api/canvas/sync (client-triggered) and the scheduled
 * canvas-sync Trigger.dev task, so assignments stay fresh — and nudges
 * keep firing — even when the user never opens the app.
 *
 * Requires a service-role client: it reads private credentials and writes past RLS.
 */
export async function syncUserCanvas(
  serviceClient: SupabaseClient<Database>,
  userId: string,
  source: "manual" | "scheduled" = "manual",
): Promise<CanvasSyncResult> {
  // Eligibility can change while the user waits in a scheduled batch.
  let query = serviceClient.from("canvas_connections")
    .select("encrypted_token, canvas_host, connection_version")
    .eq("user_id", userId);
  if (source === "scheduled") query = query.eq("reconnect_required", false);
  const { data: connection, error: readError } = await query.maybeSingle();

  if (readError) return { ok: false, reason: "db_error", message: "Could not load your Canvas connection. Try again." };

  if (!connection) {
    return {
      ok: false,
      reason: "not_connected",
      message: "Canvas not connected. Complete onboarding first.",
    };
  }

  const { encrypted_token: storedToken, canvas_host: domain, connection_version: version } = connection;
  // A slow sync must never mark a replacement token as broken.
  const updateConnection = (values: TablesUpdate<"canvas_connections">) =>
    serviceClient.from("canvas_connections").update({ ...values, updated_at: new Date().toISOString() }).eq("user_id", userId)
      .eq("connection_version", version).select("user_id");

  async function requireReconnect(reason: "decrypt_failed" | "token_expired"): Promise<CanvasSyncResult> {
    const { data, error } = await updateConnection({ reconnect_required: true });
    if (error) return { ok: false, reason: "db_error", message: "Could not save your Canvas connection status. Try again." };
    if (!data?.length) return CONNECTION_CHANGED;
    return { ok: false, reason, message: "Reconnect Canvas with a new access token to resume assignment updates." };
  }

  const context = { userId, host: domain };
  let token: string;
  try {
    token = await decrypt(storedToken, context);
  } catch {
    return requireReconnect("decrypt_failed");
  }

  let fetchResult: Awaited<ReturnType<typeof getCanvasAssignments>>;
  let courses: Awaited<ReturnType<typeof getCanvasCourses>>;
  try {
    courses = await getCanvasCourses(token, domain);
    fetchResult = await getCanvasAssignments(token, domain, courses);
  } catch (err) {
    if (err instanceof CanvasAuthError) {
      return requireReconnect("token_expired");
    }
    const message =
      err instanceof Error ? err.message : "Canvas connection failed";
    console.error("Canvas API error:", message);
    return { ok: false, reason: "canvas_error", message: "CourseCue couldn't read your coursework from Canvas. Try syncing again later." };
  }

  const { assignments, partial } = fetchResult;

  // The UI shows last_synced_at as "Last sync". It must describe data the
  // user can actually see, so stamp only AFTER the writes below succeed —
  // stamping first showed "just now" over stale data when writes failed.
  async function finishSync(synced: number): Promise<CanvasSyncResult> {
    if (partial) {
      return {
        ok: false, reason: "partial", synced,
        message: "Canvas denied access to some undated work. Check Canvas for missing assignments.",
      };
    }
    const values: TablesUpdate<"canvas_connections"> = {
      last_synced_at: new Date().toISOString(), reconnect_required: false,
    };
    // Upgrade v1 only in the version-guarded success write.
    if (!storedToken.startsWith(V2_PREFIX)) values.encrypted_token = await encrypt(token, context);
    const { data } = await updateConnection(values).throwOnError();
    return data?.length ? { ok: true, synced } : CONNECTION_CHANGED;
  }

  try {
    if (assignments.length === 0) return await finishSync(0);

    // Catch a rotation that occurred while this sync was fetching Canvas data.
    const { data: currentConnection } = await serviceClient.from("canvas_connections").select("user_id")
      .eq("user_id", userId).eq("connection_version", version).maybeSingle().throwOnError();
    if (!currentConnection) return CONNECTION_CHANGED;

    // Build course name map from Canvas API response
    const courseNameMap = new Map(
      courses.map((c: CanvasCourse) => [c.id, c.name])
    );

    const uniqueCourseIds = [...new Set(assignments.map((a) => a.canvas_course_id))];

    await serviceClient
      .from("courses")
      .upsert(
        uniqueCourseIds.map((cid) => ({
          user_id: userId,
          canvas_course_id: cid,
          name: courseNameMap.get(cid) ?? `Course ${cid}`,
        })),
        { onConflict: "user_id,canvas_course_id" }
      )
      .throwOnError();

    const { data: dbCourses } = await serviceClient
      .from("courses")
      .select("id,canvas_course_id")
      .eq("user_id", userId)
      .in("canvas_course_id", uniqueCourseIds)
      .throwOnError();

    const courseMap = new Map(
      (dbCourses ?? []).map((c) => [c.canvas_course_id, c.id])
    );

    // Fetch existing rows so the planner can (a) keep dismissed rows hidden,
    // (b) preserve
    // locally-marked completions Canvas can't see (offline/paper submissions),
    // (d) stamp updated_at when Canvas is what flips a row to completed.
    const existingRows = await readAllPages((from, to) => serviceClient
      .from("assignments")
      .select("id, user_id, canvas_host, canvas_course_id, canvas_assignment_id, is_completed, dismissed_at, updated_at, html_url")
      .eq("user_id", userId).order("id").range(from, to));

    // Upgrade legacy quiz/discussion identities only when the actual Canvas URL matches.
    // This preserves that item's status without borrowing another assignment's state.
    for (const assignment of assignments.filter(a => a.canvas_assignment_id < 0 && a.html_url)) {
      if (!courseMap.has(assignment.canvas_course_id)) continue;
      const inCourse = (row: ExistingRow) =>
        row.canvas_host === domain && row.canvas_course_id === assignment.canvas_course_id;
      if (existingRows.some(row => inCourse(row) && row.canvas_assignment_id === assignment.canvas_assignment_id)) continue;
      const legacy = existingRows.find(row => inCourse(row) && row.canvas_assignment_id > 0 && row.html_url === assignment.html_url);
      if (!legacy) continue;
      await serviceClient.from("assignments").update({ canvas_assignment_id: assignment.canvas_assignment_id })
        .eq("id", legacy.id).eq("user_id", userId).eq("canvas_host", domain)
        .eq("canvas_course_id", assignment.canvas_course_id).eq("canvas_assignment_id", legacy.canvas_assignment_id)
        .throwOnError();
      legacy.canvas_assignment_id = assignment.canvas_assignment_id;
    }

    const { rows } = buildSyncPlan(
      assignments,
      existingRows ?? [],
      courseMap,
      userId,
      domain,
      new Date().toISOString()
    );

    await persistSyncPlan(serviceClient, rows, existingRows);

    // rows written, not raw Canvas count — dismissed-skipped and
    // course-less items were never persisted, so don't claim them.
    return await finishSync(rows.length);
  } catch (err) {
    // Surface the real reason: "Database error" alone made two separate
    // outages undebuggable from the toast alone. PostgREST messages here may
    // name constraints but never include row values or tokens.
    console.error("Supabase sync error:", err);
    return { ok: false, reason: "db_error", message: "Could not save your Canvas sync. Please try again." };
  }
}

/** Metadata refreshes never write a stale local completion value. Canvas completion
 * uses the version read at the start, so a concurrent user toggle wins. */
export async function persistSyncPlan(
  client: SupabaseClient<Database>, rows: TablesInsert<"assignments">[], existingRows: ExistingRow[],
): Promise<void> {
  const existing = new Map(existingRows.map(row => [identityKey(row), row]));
  for (let offset = 0; offset < rows.length; offset += 100) {
    const batch = rows.slice(offset, offset + 100);
    const fresh = batch.filter(row => !existing.has(identityKey(row)));
    for (const group of partitionForUpsert(fresh)) {
      if (group.length) await client.from("assignments").upsert(group,
        { onConflict: ASSIGNMENT_CONFLICT, ignoreDuplicates: true }).throwOnError();
    }
    const metadata = batch.map(row => {
      const { is_completed, updated_at, ...fields } = row;
      void is_completed; void updated_at;
      return fields;
    });
    await client.from("assignments").upsert(metadata, { onConflict: ASSIGNMENT_CONFLICT }).throwOnError();
    const transitions = batch.filter(row => row.updated_at && existing.get(identityKey(row))?.updated_at);
    for (let i = 0; i < transitions.length; i += 5) {
      await Promise.all(transitions.slice(i, i + 5).map(row => {
        const before = existing.get(identityKey(row))!;
        return client.from("assignments").update({ is_completed: true, updated_at: row.updated_at })
          .eq("id", before.id).eq("user_id", row.user_id).eq("updated_at", before.updated_at!)
          .eq("is_completed", false).is("dismissed_at", null).throwOnError();
      }));
    }
  }
}
