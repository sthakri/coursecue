import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/database.types";
import { CanvasAuthError, getCanvasAssignments, getCanvasCourses } from "@/lib/canvas";
import { decrypt, encrypt, V2_PREFIX } from "@/lib/crypto";

const failures = {
  not_connected: "Canvas not connected. Complete onboarding first.",
  connection_changed: "Your Canvas connection changed. Try syncing again.",
  db_error: "Could not save your Canvas sync. Please try again.",
  canvas_error: "CourseCue couldn't read your coursework from Canvas. Try syncing again later.",
  decrypt_failed: "Reconnect Canvas with a new access token to resume assignment updates.",
  token_expired: "Reconnect Canvas with a new access token to resume assignment updates.",
};

type Failure = keyof typeof failures;
export type CanvasSyncResult =
  | { ok: true; synced: number }
  | { ok: false; reason: "coalesced" }
  | { ok: false; reason: "partial"; synced: number; message: string }
  | { ok: false; reason: Failure; message: string };

function failure(reason: Failure) {
  return { ok: false, reason, message: failures[reason] } as const;
}

export async function syncUserCanvas(
  client: SupabaseClient<Database>,
  userId: string,
  source: "manual" | "auto" | "scheduled" = "manual",
): Promise<CanvasSyncResult> {
  const { data: connection, error } = await client.from("canvas_connections")
    .select("connection_version").eq("user_id", userId).maybeSingle();
  if (error) return failure("db_error");
  if (!connection) return failure("not_connected");

  const owner = { p_user_id: userId, p_version: connection.connection_version };
  const { data: claim, error: claimError } = await client.rpc("claim_canvas_sync", { ...owner, p_source: source });
  if (claimError || !claim || typeof claim !== "object" || Array.isArray(claim)) return failure("db_error");
  if (claim.status === "ineligible") return failure("not_connected");
  if (claim.status === "coalesced") return { ok: false, reason: "coalesced" };
  if (claim.status !== "claimed" || typeof claim.run !== "string" || typeof claim.lease_id !== "string"
    || typeof claim.canvas_host !== "string" || typeof claim.encrypted_token !== "string") return failure("db_error");

  const lease = { ...owner, p_run: claim.run, p_lease: claim.lease_id };
  const context = { userId, host: claim.canvas_host };
  const controller = new AbortController();
  const { signal } = controller;
  let pending: Promise<void> | undefined;
  async function renew() {
    const { data, error } = await client.rpc("renew_canvas_sync", lease);
    if (error || !data) controller.abort();
  }
  const timer = setInterval(() => {
    if (pending || signal.aborted) return;
    pending = renew().catch(() => controller.abort()).finally(() => { pending = undefined; });
  }, 30_000);

  let reason: Failure = "decrypt_failed";
  try {
    const token = await decrypt(claim.encrypted_token, context);
    signal.throwIfAborted();
    reason = "canvas_error";
    const courses = await getCanvasCourses(token, context.host, signal);
    signal.throwIfAborted();
    const { assignments, partial } = await getCanvasAssignments(token, context.host, courses, signal);
    reason = "db_error";
    const roster = new Map(courses.map(({ id, ...fields }) => [id, { canvas_course_id: id, ...fields, in_roster: true }]));
    // Planner items can reference courses missing from the active student roster.
    const extra = new Set(assignments.map(a => a.canvas_course_id).filter(id => !roster.has(id)));
    const snapshot = {
      ...lease,
      p_courses: [...roster.values(), ...Array.from(extra, id => ({ canvas_course_id: id, in_roster: false }))],
      p_assignments: assignments,
      p_partial: partial,
      p_ciphertext: !partial && !claim.encrypted_token.startsWith(V2_PREFIX) ? await encrypt(token, context) : null,
    };

    // Drain a renewal racing the last page before releasing the lease.
    clearInterval(timer);
    await pending;
    signal.throwIfAborted();
    // Replay the identical run once if the commit acknowledgement was lost.
    const publish = async () => client.rpc("publish_canvas_sync", snapshot);
    let result = await publish().catch(() => null);
    if (!result || result.status === 0 || result.status >= 500) result = await publish();
    if (result.error?.code === "P0001") return failure("connection_changed");
    if (result.error || result.data === null) throw new Error("Publish failed");
    const synced = result.data;
    if (!partial) return { ok: true, synced };
    return {
      ok: false, reason: "partial", synced,
      message: "Canvas denied access to some undated work. Check Canvas for missing assignments.",
    };
  } catch (error) {
    clearInterval(timer);
    await pending;
    if (signal.aborted) return failure("connection_changed");
    controller.abort();
    if (error instanceof CanvasAuthError) reason = "token_expired";
    const finished = await client.rpc("finish_canvas_sync_failure", { ...lease, p_reason: reason });
    if (finished.error) return failure("db_error");
    return failure(finished.data ? reason : "connection_changed");
  }
}
