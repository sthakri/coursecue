vi.mock("@/lib/canvas-request", () => ({ canvasRequest: (...args: unknown[]) => fetch(...args as Parameters<typeof fetch>) }));
import { describe, it, expect, vi, afterEach } from "vitest";
import { CanvasAuthError, fetchAllPages, getCanvasAssignments, getCanvasCourses } from "@/lib/canvas";

const HOST = "https://school.instructure.com";

it("keeps blank courses and limits nullable roster evidence to lifecycle fields", async () => {
  const start = "2026-08-25T08:00:00-05:00";
  const end = "2026-12-21T12:00:00Z";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page([
    { id: 1, name: "  ", end_at: "bad", enrollment_term_id: 7 },
    { id: 2, name: "Lab", term: { id: 8, name: "Fall", start_at: start, end_at: end },
      start_at: start, end_at: end, workflow_state: "available",
      enrollments: [{ type: "student", enrollment_state: "active", user_id: 123 }] },
  ])));
  const [blank, lab] = await getCanvasCourses("tok", "school.instructure.com");
  expect(blank).toMatchObject({ name: null, term_id: 7, term_name: null, course_end_at: null, enrollments: null });
  expect(lab).toMatchObject({ term_id: 8, term_name: "Fall", term_start_at: start, term_end_at: end,
    course_start_at: start, course_end_at: end, workflow_state: "available",
    enrollments: [{ type: "student", enrollment_state: "active", start_at: null, end_at: null }] });
});

it("keeps a repeated Canvas ID from separate courses through fetch", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page([
    { course_id: 1, plannable_type: "assignment", plannable_id: 91, plannable: { title: "Visible exam" } },
    { course_id: 2, plannable_type: "assignment", plannable_id: 91, plannable: { title: "Visible exam" } },
  ])));
  const { assignments: items } = await getCanvasAssignments("tok", "school.instructure.com");
  expect(items.map(item => item.canvas_course_id)).toEqual([1, 2]);
});

it("keeps planner coursework when a listed course forbids its assignments endpoint", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page([
    { course_id: 1, plannable_type: "assignment", plannable_id: 91, plannable: { title: "Visible exam" } },
  ])).mockResolvedValueOnce(new Response(null, { status: 403 })));
  const { assignments: result, partial } = await getCanvasAssignments("tok", "school.instructure.com", [{ id: 1, name: "Restricted course" }]);
  expect(partial).toBe(true);
  expect(result).toHaveLength(1);
  expect(result[0].title).toBe("Visible exam");
});

it("keeps planner coursework when Canvas rejects a course request but accepts the token on the user's profile", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(page([
      { course_id: 1, plannable_type: "assignment", plannable_id: 91, plannable: { title: "Visible exam" } },
    ]))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ id: 7 }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(getCanvasAssignments("tok", "school.instructure.com", [{ id: 1, name: "Restricted course" }]))
    .resolves.toMatchObject({ partial: true, assignments: [{ title: "Visible exam" }] });
  expect(fetchMock).toHaveBeenLastCalledWith(`${HOST}/api/v1/users/self/profile`, "tok");
});

it.each([true, false])("confirms a rejected token with an auth header or profile request (header: %s)", async hasHeader => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(null, {
      status: 401,
      headers: hasHeader ? { "WWW-Authenticate": "Bearer" } : undefined,
    }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(fetchAllPages("tok", "school.instructure.com", `${HOST}/api/v1/courses`)).rejects.toBeInstanceOf(CanvasAuthError);
  expect(fetchMock).toHaveBeenCalledTimes(hasHeader ? 1 : 2);
});

it("imports undated quizzes and assignments with submission status and skips unpublished work", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([
      { id: 91, name: "Undated practice quiz", due_at: null, published: true, submission: { workflow_state: "submitted" } },
      { id: 92, name: "Reading", due_at: null, published: true },
      { id: 93, name: "Draft exam", published: false },
    ]));
  vi.stubGlobal("fetch", fetchMock);
  const { assignments: result, partial } = await getCanvasAssignments("tok", "school.instructure.com", [{ id: 1, name: "Course" }]);
  expect(partial).toBe(false);
  expect(result).toEqual([
    expect.objectContaining({ canvas_assignment_id: 91, title: "Undated practice quiz", due_at: null, is_completed: true }),
    expect.objectContaining({ canvas_assignment_id: 92, title: "Reading", due_at: null, is_completed: false }),
  ]);
  expect(fetchMock.mock.calls[1][0]).toContain("bucket=undated&include[]=submission");
});

function page(body: unknown[], link?: string): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: link ? { Link: link } : undefined,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchAllPages", () => {
  // Regression: any response with a Link header used to throw
  // TypeError "Invalid URL" (host was read from nextUrl AFTER clearing it),
  // which killed every sync at the API layer with toast "Invalid URL".
  it("follows a same-host next link and accumulates all pages", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([{ id: 1 }], `<${HOST}/api/v1/x?page=2>; rel="next"`))
      .mockResolvedValueOnce(page([{ id: 2 }], `<${HOST}/api/v1/x?page=1>; rel="first"`));
    vi.stubGlobal("fetch", fetchMock);

    const items = await fetchAllPages<{ id: number }>("tok", "school.instructure.com", `${HOST}/api/v1/x`);

    expect(items).toEqual([{ id: 1 }, { id: 2 }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(`${HOST}/api/v1/x?page=2`);
  });

  it.each(["https://evil.example.com/x", "http://school.instructure.com/x", "bad", ""])(
    "rejects an invalid next link without forwarding credentials (%s)", async target => {
      const request = vi.fn().mockResolvedValueOnce(page([{ id: 1 }], `<${target}>; rel="next"`));
      vi.stubGlobal("fetch", request);
      await expect(fetchAllPages("tok", "school.instructure.com", HOST)).rejects.toThrow("pagination");
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("handles a single page without a Link header", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(page([{ id: 1 }]));
    vi.stubGlobal("fetch", fetchMock);

    const items = await fetchAllPages<{ id: number }>("tok", "school.instructure.com", `${HOST}/api/v1/x`);

    expect(items).toEqual([{ id: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it("rejects redirects without requesting their destination", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { Location: "https://127.0.0.1" } }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(fetchAllPages("tok", "school.instructure.com", `${HOST}/api/v1/x`)).rejects.toThrow("HTTP 302");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
it("does not accept a truncated result at the pagination cap", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => page([{ id: 1 }], `<${HOST}/api/v1/x?page=2>; rel="next"`)));
  await expect(fetchAllPages("tok", "school.instructure.com", `${HOST}/api/v1/x`)).rejects.toThrow("too many pages");
});
