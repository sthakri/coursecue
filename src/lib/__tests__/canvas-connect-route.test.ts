import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/canvas/connect/route";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), readProfile: vi.fn(), upsert: vi.fn(), check: vi.fn(), encrypt: vi.fn(), limit: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/canvas", () => ({ testCanvasConnection: mocks.check }));
vi.mock("@/lib/crypto", () => ({ encrypt: mocks.encrypt }));
vi.mock("@upstash/ratelimit", () => ({ Ratelimit: class { static slidingWindow() {} limit = mocks.limit; } }));
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: mocks.getUser },
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: mocks.readProfile }) }),
    upsert: mocks.upsert,
  }),
}) }));

const body = { domain: " https://School.Instructure.com/ ", token: " 3~replacement\n", timezone: "America/Chicago" };
const request = (input: unknown = body) => new NextRequest("http://localhost/api/canvas/connect", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(input),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "student" } } });
  mocks.limit.mockResolvedValue({ success: true });
  mocks.readProfile.mockResolvedValue({ data: null, error: null });
  mocks.check.mockResolvedValue({ success: true, courseCount: 1 });
  mocks.encrypt.mockResolvedValue("ciphertext");
  mocks.upsert.mockResolvedValue({ error: null });
});

describe("Canvas connection route", () => {
  it.each([true, false])("verifies and saves credentials server-side (reconnecting: %s)", async reconnecting => {
    if (reconnecting) mocks.readProfile.mockResolvedValue({ data: { onboarding_complete: true }, error: null });
    const result = await POST(request());

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ success: true, courseCount: 1, domain: "school.instructure.com", reconnecting });
    expect(mocks.check).toHaveBeenCalledWith("3~replacement", "school.instructure.com");
    expect(mocks.encrypt).toHaveBeenCalledWith("3~replacement");
    expect(mocks.upsert).toHaveBeenCalledWith({
      id: "student", canvas_domain: "school.instructure.com", canvas_token: "ciphertext", canvas_reconnect_required: false,
      canvas_connection_version: expect.stringMatching(/^[a-f0-9-]{36}$/),
      ...(reconnecting ? {} : { timezone: "America/Chicago" }),
    });
  });

  it("leaves saved credentials untouched when Canvas rejects the replacement", async () => {
    mocks.check.mockResolvedValue({ success: false, courseCount: 0, error: "Canvas rejected the token." });
    const result = await POST(request());

    expect(result.status).toBe(422);
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("validates input before issuing requests to Canvas", async () => {
    const result = await POST(request({ ...body, timezone: "Invalid/Timezone" }));
    expect(result.status).toBe(422);
    expect(mocks.check).not.toHaveBeenCalled();
  });
});
