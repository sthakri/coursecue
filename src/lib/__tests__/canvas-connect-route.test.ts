import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, POST } from "@/app/api/canvas/connect/route";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), readProfile: vi.fn(), saveProfile: vi.fn(), eq: vi.fn(), upsert: vi.fn(), check: vi.fn(), readConnection: vi.fn(), encrypt: vi.fn(), limit: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/canvas-request", () => ({ canvasRequest: mocks.check }));
vi.mock("@/lib/crypto", () => ({ encrypt: mocks.encrypt }));
vi.mock("@upstash/ratelimit", () => ({ Ratelimit: class { static slidingWindow() {} limit = mocks.limit; } }));
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: mocks.getUser },
  from: () => ({
    select: (fields: string) => {
      expect(fields).toBe("onboarding_complete");
      return { eq: () => ({ maybeSingle: mocks.readProfile }) };
    },
  }),
}) }));

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({
  from: (table: string) => {
    if (table === "profiles") return { upsert: mocks.saveProfile };
    expect(table).toBe("canvas_connections");
    return {
      select: (fields: string) => {
        expect(fields).toBe("canvas_host, canvas_user_id");
        return { eq: (key: string, owner: string) => {
          expect([key, owner]).toEqual(["user_id", "student"]);
          return { maybeSingle: mocks.readConnection };
        } };
      },
      upsert: mocks.upsert, delete: () => ({ eq: mocks.eq }),
    };
  },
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
  mocks.readConnection.mockResolvedValue({ data: null, error: null });
  mocks.check.mockResolvedValueOnce(Response.json({ id: 42 })).mockResolvedValueOnce(Response.json([{}]));
  mocks.encrypt.mockResolvedValue("ciphertext");
  mocks.saveProfile.mockResolvedValue({ error: null });
  mocks.upsert.mockResolvedValue({ error: null });
});

describe("Canvas connection route", () => {
  it.each([true, false])("verifies and saves credentials server-side (reconnecting: %s)", async reconnecting => {
    if (reconnecting) mocks.readProfile.mockResolvedValue({ data: { onboarding_complete: true }, error: null });
    const result = await POST(request());

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ success: true, courseCount: 1, domain: "school.instructure.com", reconnecting });
    expect(mocks.check).toHaveBeenNthCalledWith(1, "https://school.instructure.com/api/v1/users/self", "3~replacement");
    expect(mocks.encrypt).toHaveBeenCalledWith("3~replacement", { userId: "student", host: "school.instructure.com" });
    if (reconnecting) expect(mocks.saveProfile).not.toHaveBeenCalled();
    else expect(mocks.saveProfile).toHaveBeenCalledWith({ id: "student", timezone: "America/Chicago" });
    expect(mocks.upsert).toHaveBeenCalledWith({
      user_id: "student", canvas_host: "school.instructure.com", canvas_user_id: 42, encrypted_token: "ciphertext",
      connection_version: expect.stringMatching(/^[a-f0-9-]{36}$/), reconnect_required: false,
      last_synced_at: null, updated_at: expect.any(String),
    });
  });

  it.each([
    ["school.instructure.com", 42],
    ["school.instructure.com", null],
    ["other.instructure.com", 99],
  ])("saves the verified identity over host %s and prior ID %s", async (canvas_host, canvas_user_id) => {
    mocks.readConnection.mockResolvedValue({ data: { canvas_host, canvas_user_id } });
    mocks.readProfile.mockResolvedValue({ data: { onboarding_complete: true } });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({
      canvas_host: "school.instructure.com", canvas_user_id: 42,
    }));
  });

  it("requires disconnect before replacing a different account on the same host", async () => {
    mocks.readConnection.mockResolvedValue({ data: { canvas_host: "school.instructure.com", canvas_user_id: 99 } });
    const result = await POST(request());
    expect(result.status).toBe(409);
    expect(mocks.check).toHaveBeenCalledOnce();
    expect(await result.json()).toEqual({ error: "Disconnect Canvas first to switch accounts on this site." });
    expect(mocks.saveProfile).not.toHaveBeenCalled();
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("fails closed when the saved account cannot be read", async () => {
    mocks.readConnection.mockResolvedValue({ error: { code: "read_failed" } });
    expect((await POST(request())).status).toBe(500);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("reports a concurrent account switch as a conflict", async () => {
    mocks.upsert.mockResolvedValue({ error: { code: "PT409" } });
    expect((await POST(request())).status).toBe(409);
  });

  it.each([null, 0, -1, 1.5, "42", Number.MAX_SAFE_INTEGER + 1])("rejects invalid self ID %s", async id => {
    mocks.check.mockReset().mockResolvedValueOnce(Response.json({ id }));
    expect((await POST(request())).status).toBe(422);
    expect(mocks.check).toHaveBeenCalledOnce();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("disconnects only the authenticated owner", async () => {
    mocks.eq.mockResolvedValue({ error: null });
    expect((await DELETE()).status).toBe(204);
    expect(mocks.eq).toHaveBeenCalledWith("user_id", "student");
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    expect((await DELETE()).status).toBe(401);
    expect(mocks.eq).toHaveBeenCalledTimes(1);
  });

  it("leaves saved credentials untouched when Canvas rejects the replacement", async () => {
    mocks.check.mockReset().mockResolvedValueOnce(new Response(null, { status: 401 }));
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
