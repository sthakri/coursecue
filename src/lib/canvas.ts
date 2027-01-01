import { z } from "zod";
import { canvasRequest } from "@/lib/canvas-request";
import { TablesInsert } from "@/database.types";

type CanvasAssignment = Omit<TablesInsert<"assignments">, "user_id" | "course_id" | "canvas_host">;

const label = z.string().trim().min(1).nullable().catch(null);
const instant = z.iso.datetime({ offset: true }).nullable().catch(null);
const canvasId = z.number().int().positive();
const courseSchema = z.object({
  id: canvasId, name: label, enrollment_term_id: canvasId.nullable().catch(null),
  term: z.object({ id: canvasId.nullable().catch(null), name: label, start_at: instant, end_at: instant }).nullable().catch(null),
  start_at: instant, end_at: instant, workflow_state: label,
  enrollments: z.array(z.object({
    type: label, enrollment_state: label, start_at: instant, end_at: instant,
  })).nullable().catch(null),
}).transform(c => ({
  id: c.id, name: c.name, term_id: c.term?.id ?? c.enrollment_term_id,
  term_name: c.term?.name ?? null, term_start_at: c.term?.start_at ?? null, term_end_at: c.term?.end_at ?? null,
  course_start_at: c.start_at, course_end_at: c.end_at, workflow_state: c.workflow_state, enrollments: c.enrollments,
}));
export type CanvasCourse = z.infer<typeof courseSchema>;

// Canvas returns 401 for both invalid tokens and some permission errors.
export class CanvasAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanvasAuthError";
  }
}

class CanvasPermissionError extends Error {}

const ALLOWED_CANVAS_DOMAINS = /^(?:(?:[a-zA-Z0-9-]+\.)+(?:instructure\.com|instructure\.io)|[a-zA-Z0-9-]+\.[a-zA-Z0-9-]+\.[a-zA-Z]{2,})$/;

function validateCanvasDomain(domain: string): void {
  if (!ALLOWED_CANVAS_DOMAINS.test(domain) || domain.includes(":")) {
    throw new Error("Enter the hostname of your school’s Canvas site, without a path or port.");
  }
}

export async function fetchAllPages<T>(
  token: string,
  domain: string,
  url: string,
  signal?: AbortSignal,
): Promise<T[]> {
  validateCanvasDomain(domain);
  const origin = `https://${domain.toLowerCase()}`;
  const all: T[] = [];
  const readPage = (page: string) => signal ? canvasRequest(page, token, signal) : canvasRequest(page, token);
  let nextUrl = url;
  let pageCount = 0;
  const MAX_PAGES = 50;

  while (nextUrl && pageCount < MAX_PAGES) {
    pageCount++;
    if (new URL(nextUrl).origin !== origin) throw new Error("Unsafe Canvas pagination URL");
    const response = await readPage(nextUrl);

    if (!response.ok) {
      if (response.status === 401) {
        if (response.headers.has("WWW-Authenticate")) {
          throw new CanvasAuthError("Canvas rejected the access token.");
        }
        // Some installations strip the authentication header. Confirm on
        // the user's own profile before claiming their token is invalid.
        const profile = await readPage(`${origin}/api/v1/users/self/profile`);
        if (profile.status === 401) throw new CanvasAuthError("Canvas rejected the access token.");
        if (profile.ok) throw new CanvasPermissionError("Canvas did not allow access to this coursework.");
        throw new Error(`Canvas token check returned HTTP ${profile.status}`);
      }
      if (response.status === 403) throw new CanvasPermissionError("Canvas did not allow access to this coursework.");
      throw new Error(`Canvas API returned HTTP ${response.status}: ${response.statusText}`);
    }

    const data: T[] = await response.json();
    if (!Array.isArray(data)) throw new Error("Unexpected Canvas response");
    all.push(...data);

    nextUrl = "";
    for (const link of response.headers.get("Link")?.split(/,(?=\s*<)/) ?? []) {
      const match = link.match(/^\s*<([^<>\s]+)>\s*;(.*)$/);
      if (!match) throw new Error("Invalid Canvas pagination link");
      const [, target, parameters] = match;
      const relation = parameters.match(/(?:^|;)\s*rel\s*=\s*(?:"([^"]+)"|([^";\s]+))\s*(?:;|$)/i);
      if (!relation) throw new Error("Invalid Canvas pagination relation");
      if (!(relation[1] ?? relation[2]).toLowerCase().split(/\s+/).includes("next")) continue;
      if (nextUrl || URL.parse(target)?.origin !== origin) {
        throw new Error("Invalid Canvas pagination URL");
      }
      nextUrl = target;
    }
  }

  if (nextUrl) throw new Error("Canvas returned too many pages. Sync was not applied.");
  return all;
}

export async function getCanvasCourses(
  token: string,
  domain: string,
  signal?: AbortSignal,
): Promise<CanvasCourse[]> {
  await validateCanvasDomain(domain);

  const url = `https://${domain}/api/v1/courses?per_page=100&enrollment_state=active&enrollment_type=student&include[]=term`;
  const courses = await fetchAllPages<unknown>(token, domain, url, signal);

  return courses.map(raw => courseSchema.parse(raw));
}

export function isCanvasItemCompleted(item: Record<string, unknown>): boolean {
  const plannable = item.plannable as Record<string, unknown> | undefined;
  const submissions = item.submissions;
  const plannerOverride = item.planner_override as Record<string, unknown> | undefined;

  // 1. Check student planner override (marked complete in Canvas UI).
  // NOTE: `dismissed` is deliberately NOT completion — hiding an item in the
  // Canvas Planner is not doing the work. Counting it as completed inflated
  // completion rates and silently dropped items from overdue lists.
  if (plannerOverride?.marked_complete === true) {
    return true;
  }

  // 2. Check direct submissions boolean
  if (submissions === true) {
    return true;
  }

  // 3. Check submissions object
  if (typeof submissions === "object" && submissions !== null) {
    const sub = submissions as Record<string, unknown>;
    if (sub.submitted === true || sub.has_submission === true || sub.excused === true) {
      return true;
    }
    if (typeof sub.workflow_state === "string") {
      const state = sub.workflow_state.toLowerCase();
      if (["submitted", "graded", "pending_review", "complete"].includes(state)) {
        return true;
      }
    }
  }

  // 4. Check array submissions
  if (Array.isArray(submissions) && submissions.length > 0) {
    return submissions.some((s) => {
      if (typeof s === "object" && s !== null) {
        const sub = s as Record<string, unknown>;
        if (sub.submitted === true || sub.has_submission === true || sub.excused === true) return true;
        if (typeof sub.workflow_state === "string") {
          const state = sub.workflow_state.toLowerCase();
          return ["submitted", "graded", "pending_review", "complete"].includes(state);
        }
      }
      return false;
    });
  }

  // 5. Check plannable submission status
  if (plannable?.has_submitted_submissions === true) {
    return true;
  }

  return false;
}

// Canvas changes the type of gradable items in planner items: an assignment
// that links to a quiz arrives with plannable_type "quiz", and a graded
// discussion arrives as "discussion_topic" (planner_item_json in canvas-lms
// overwrites the type and plannable_id with the quiz or topic id). Filtering
// on "assignment" alone dropped every classic quiz and graded discussion.
const PLANNABLE_SYNCED_TYPES = new Set(["assignment", "quiz", "discussion_topic"]);

/**
 * Map one planner item to an assignment row, or null for types we do not
 * track (planner notes, wiki pages, calendar events, announcements).
 * Assignment-backed work keeps its Canvas assignment ID. Other quizzes use
 * negative even IDs; discussions use negative odd IDs, avoiding collisions.
 */
export function plannerItemToAssignment(item: unknown, domain: string): CanvasAssignment | null {
  if (typeof item !== "object" || item === null) return null;
  const record = item as Record<string, unknown>;
  if (typeof record.plannable_type !== "string" || !PLANNABLE_SYNCED_TYPES.has(record.plannable_type)) {
    return null;
  }
  const plannable = record.plannable as Record<string, unknown> | undefined;
  // Some Canvas installs return a path-only html_url ("/courses/1/..."),
  // which would resolve against the CourseCue origin and 404. Make it absolute.
  const rawUrl = typeof record.html_url === "string" ? record.html_url : null;
  let html_url: string | null = null;
  try {
    const origin = `https://${domain.toLowerCase()}`;
    const url = new URL(rawUrl ?? "", origin);
    if (rawUrl && url.origin === origin && !url.username && !url.password) html_url = url.href;
  } catch { /* Unusable external URLs never become links. */ }
  const itemId = Number(plannable?.assignment_id ?? record.plannable_id);
  const courseId = Number(record.course_id);
  if (!Number.isSafeInteger(itemId) || itemId <= 0 || !Number.isSafeInteger(courseId) || courseId <= 0) return null;
  const nativeAssignment = record.plannable_type === "assignment" || plannable?.assignment_id != null;
  const canvasId = nativeAssignment ? itemId : -(itemId * 2 + (record.plannable_type === "quiz" ? 0 : 1));
  if (!Number.isSafeInteger(canvasId)) return null;
  return {
    canvas_assignment_id: canvasId,
    canvas_course_id: courseId,
    title: String(plannable?.title ?? ""),
    due_at: typeof plannable?.due_at === "string"
      ? plannable.due_at
      : typeof record.plannable_date === "string"
      ? record.plannable_date
      : null,
    points_possible:
      plannable?.points_possible != null
        ? Number(plannable.points_possible)
        : null,
    html_url,
    submission_types: Array.isArray(plannable?.submission_types)
      ? (plannable.submission_types as string[])
      : [],
    is_completed: isCanvasItemCompleted(record),
    priority: 3,
  };
}

// Fetch and planning each cover one owner on one Canvas host.
export function dedupeCoursework<T extends { canvas_course_id: number; canvas_assignment_id: number }>(items: T[]): T[] {
  return [...new Map(items.map(item => [`${item.canvas_course_id}:${item.canvas_assignment_id}`, item])).values()];
}

export async function getCanvasAssignments(
  token: string,
  domain: string,
  courses: Pick<CanvasCourse, "id" | "name">[] = [],
  signal?: AbortSignal,
): Promise<{ assignments: CanvasAssignment[]; partial: boolean }> {
  await validateCanvasDomain(domain);

  const today = new Date();
  const startDate = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
  const endDate = new Date(today.getTime() + 60 * 24 * 60 * 60 * 1000);
  const params = new URLSearchParams({
    per_page: "100",
    start_date: startDate.toISOString(),
    end_date: endDate.toISOString(),
  });

  const assignmentsUrl = `https://${domain}/api/v1/planner/items?${params}`;
  const items = await fetchAllPages<unknown>(token, domain, assignmentsUrl, signal);

  const assignments = items
    .map((item) => plannerItemToAssignment(item, domain))
    .filter((a): a is CanvasAssignment => a !== null);
  // The date-based planner omits work without a deadline. Fetch it separately
  // from each active course, including per-student submission status.
  let partial = false;
  for (let offset = 0; offset < courses.length; offset += 5) {
    const batches = await Promise.all(courses.slice(offset, offset + 5).map(async course => {
      let undated: Record<string, unknown>[];
      try {
        undated = await fetchAllPages<Record<string, unknown>>(token, domain,
          `https://${domain}/api/v1/courses/${course.id}/assignments?bucket=undated&include[]=submission&per_page=100`, signal);
      } catch (error) {
        // A listed course can forbid its assignments endpoint (unpublished or
        // restricted course). Keep accessible planner work; never hide other failures.
        if (!(error instanceof CanvasPermissionError)) throw error;
        partial = true;
        return [];
      }
      return undated.filter(item => item.published !== false).map(item => plannerItemToAssignment({
        course_id: course.id, plannable_type: "assignment", plannable_id: item.id,
        html_url: item.html_url, plannable: { ...item, title: item.name }, submissions: item.submission,
      }, domain)).filter((item): item is CanvasAssignment => item !== null);
    }));
    assignments.push(...batches.flat());
  }
  return { assignments: dedupeCoursework(assignments), partial };
}

export const canvasAccountConflict = "Disconnect Canvas first to switch accounts on this site.";

export async function testCanvasConnection(
  token: string,
  domain: string,
  expectedUserId?: number | null,
): Promise<
  | { success: true; courseCount: number; canvasUserId: number; error?: never }
  | { success: false; courseCount: 0; error: string; conflict?: boolean }
> {
  try {
    await validateCanvasDomain(domain);

    function failure(status: number) {
      const error = status === 401 || status === 403
        ? "Canvas couldn't verify your access token. Check it or create a new token, then try again."
        : status === 429
          ? "Canvas is receiving too many requests. Wait a few minutes, then try again."
          : "Canvas is unavailable right now. Please try again later.";
      return { success: false, courseCount: 0, error } as const;
    }

    const self = await canvasRequest(`https://${domain}/api/v1/users/self`, token);
    if (!self.ok) return failure(self.status);
    const { id } = z.object({ id: canvasId }).parse(await self.json());

    if (expectedUserId != null && id !== expectedUserId) {
      return { success: false, courseCount: 0, conflict: true, error: canvasAccountConflict };
    }

    const response = await canvasRequest(
      `https://${domain}/api/v1/courses?per_page=50&enrollment_state=active&enrollment_type=student`, token
    );

    if (!response.ok) return failure(response.status);
    const courses: unknown = await response.json();
    if (!Array.isArray(courses)) throw new Error("Unexpected Canvas response");
    return { success: true, courseCount: courses.length, canvasUserId: id };
  } catch {
    return {
      success: false,
      courseCount: 0,
      error: "We couldn't connect to Canvas. Check your Canvas domain and connection, then try again.",
    };
  }
}
