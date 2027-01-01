import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/database.types";
import { decrypt, encrypt } from "@/lib/crypto";
import { syncUserCanvas } from "@/lib/canvas-sync";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/canvas/sync/route";
import { canvasSync } from "@/trigger/canvas-sync";

const createServerClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/ssr", () => ({ createServerClient }));
vi.mock("@trigger.dev/sdk", () => ({ queue: vi.fn(), schedules: { task: (config: unknown) => config } }));
vi.mock("@/lib/webpush", () => ({ sendPushNotification: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { ENCRYPTION_KEY: "a".repeat(43) + "=" } }));
vi.mock("@/lib/canvas-request", () => ({ canvasRequest: (...args: Parameters<typeof fetch>) => fetch(...args) }));

vi.mock("@upstash/ratelimit", () => ({ Ratelimit: class { static slidingWindow() {} limit = async () => ({ success: true }); } }));
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "student" } } }) },
}) }));

const context = { userId: "student", host: "school.instructure.com" };
const legacy = "BwcHBwcHBwcHBwcHYEZ8qfoUZKAZmeic5f6L8zx47fzqqI9Zcg==";

function connection(afterListing?: () => void) {
  const profile = {
    user_id: context.userId,
    connection_version: "f7d1b8b3-9dd6-4a46-9d08-8addcd318ebc",
    canvas_host: context.host,
    encrypted_token: legacy,
    reconnect_required: false,
    last_synced_at: "2026-11-29T07:00:00.000Z",
  };
  let active = false;
  const rpc = vi.fn((name: string, args: Record<string, string>) => {
    const current = args.p_version === profile.connection_version;
    if (name === "claim_canvas_sync") {
      if (!current || (args.p_source === "scheduled" && profile.reconnect_required)) return { data: { status: "ineligible" } };
      if (active) return { data: { status: "coalesced" } };
      active = true;
      return { data: { ...profile, status: "claimed", run: "9007199254740993", lease_id: "lease" } };
    }
    if (!current && name === "publish_canvas_sync") return { data: null, error: { code: "P0001" } };
    if (!current) return { data: false };
    if (name === "renew_canvas_sync") return { data: active };
    active = false;
    if (name === "finish_canvas_sync_failure") {
      if (["token_expired", "decrypt_failed"].includes(args.p_reason)) profile.reconnect_required = true;
      return { data: true };
    }
    expect(name).toBe("publish_canvas_sync");
    if (!args.p_partial) {
      profile.last_synced_at = new Date().toISOString();
      profile.reconnect_required = false;
      profile.encrypted_token = args.p_ciphertext ?? profile.encrypted_token;
    }
    return { data: 0 };
  });
  function profileQuery() {
    const filters = new Map<keyof typeof profile, string | boolean>();
    function matches() {
      return [...filters].every(([column, value]) => profile[column] === value);
    }
    const query = {
      eq: (column: keyof typeof profile, value: string | boolean) => {
        filters.set(column, value);
        return query;
      },
      order: () => query,
      range: () => {
        const data = matches() ? [{ user_id: profile.user_id }] : [];
        afterListing?.();
        return { data, error: null };
      },
      maybeSingle: () => ({ data: matches() ? { connection_version: profile.connection_version } : null }),
    };
    return query;
  }
  const from = vi.fn(() => ({ select: profileQuery }));
  const client = { from, rpc } as unknown as SupabaseClient<Database>;
  createServerClient.mockReturnValue(client);
  return { client, profile, from, rpc };
}

const rejected = () => new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("scheduled Canvas sync", () => {
  // Run the real scheduled task with the same connection store used by manual sync.
  const run = () => (canvasSync as unknown as { run: () => Promise<unknown> }).run();

  it("coalesces scheduled and HTTP callers behind one manual fetch", async () => {
    const { client, rpc } = connection();
    const page = Promise.withResolvers<Response>();
    const request = vi.fn().mockReturnValueOnce(page.promise).mockResolvedValue(Response.json([]));
    vi.stubGlobal("fetch", request);
    const manual = syncUserCanvas(client, context.userId);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    await expect(run()).resolves.toMatchObject({ coalesced: 1, ok: 0, failed: 0 });
    for (const source of ["manual", "auto"]) {
      const response = await POST(new NextRequest(`https://example.org/api/canvas/sync?source=${source}`, { method: "POST" }));
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({ status: "in_progress" });
    }
    expect(rpc.mock.calls.map(([, args]) => args.p_source)).toEqual(["manual", "scheduled", "manual", "auto"]);
    expect(request).toHaveBeenCalledOnce();
    page.resolve(Response.json([]));
    await expect(manual).resolves.toEqual({ ok: true, synced: 0 });
  });

  it("renews every 30 seconds and cancels an active fetch on lease loss", async () => {
    vi.useFakeTimers();
    const { client, rpc, profile } = connection();
    const started = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", vi.fn((_url, _token, signal: AbortSignal) => new Promise((_, reject) => {
      started.resolve();
      signal.addEventListener("abort", () => reject(signal.reason));
    })));
    const sync = syncUserCanvas(client, context.userId);
    await started.promise;
    await vi.advanceTimersByTimeAsync(30_000);
    profile.connection_version = crypto.randomUUID();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(sync).resolves.toMatchObject({ reason: "connection_changed" });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["claim_canvas_sync", "renew_canvas_sync", "renew_canvas_sync"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replays a lost publish acknowledgement with the identical lease and snapshot", async () => {
    const { client, rpc } = connection();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([{ course_id: 4, plannable_type: "assignment", plannable_id: 7, plannable: { title: "Lab" } }])));
    const claim = rpc.getMockImplementation()!;
    rpc.mockImplementationOnce(claim).mockImplementationOnce(() => { throw new Error("Lost response"); })
      .mockReturnValueOnce({ data: 4 });
    await expect(syncUserCanvas(client, context.userId)).resolves.toEqual({ ok: true, synced: 4 });
    expect(rpc.mock.calls[1][0]).toBe("publish_canvas_sync");
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_run: "9007199254740993", p_lease: "lease",
      p_courses: [{ canvas_course_id: 4, in_roster: false }],
      p_assignments: [expect.objectContaining({ canvas_course_id: 4, canvas_assignment_id: 7, title: "Lab" })],
    });
    expect(rpc.mock.calls[2]).toEqual(rpc.mock.calls[1]);
  });

  it("skips an expired connection on later schedules without contacting Canvas", async () => {
    const { client, profile, from } = connection();
    const request = vi.fn(async () => rejected());
    vi.stubGlobal("fetch", request);
    await syncUserCanvas(client, profile.user_id);
    expect(profile.reconnect_required).toBe(true);
    request.mockClear();
    from.mockClear();

    await expect(run()).resolves.toMatchObject({ users: 0, ok: 0, expired: 0, failed: 0 });
    expect(from).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it("rechecks a queued connection flagged after selection without counting another failure", async () => {
    const { profile } = connection(() => { profile.reconnect_required = true; });
    const request = vi.fn();
    vi.stubGlobal("fetch", request);

    await expect(run()).resolves.toEqual({ users: 1, ok: 0, coalesced: 0, partial: 0, expired: 0, skipped: 1, failed: 0 });
    expect(request).not.toHaveBeenCalled();
    expect(profile.reconnect_required).toBe(true);
  });

  it("publishes a complete empty roster without inferring enrollment from planner work", async () => {
    const { client, rpc } = connection();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
    await expect(syncUserCanvas(client, context.userId)).resolves.toMatchObject({ ok: true });
    expect(rpc).toHaveBeenCalledWith("publish_canvas_sync", expect.objectContaining({
      p_courses: [], p_assignments: [], p_partial: false,
    }));
  });

  it.each([403, 200])("counts course access HTTP %i and stamps only complete runs", async status => {
    const { profile, rpc } = connection();
    const lastSync = profile.last_synced_at;
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json([{ id: 1, name: "Course" }]))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([], { status })));

    const counts = await run();
    expect(rpc).toHaveBeenCalledWith("publish_canvas_sync", expect.objectContaining({
      p_courses: [expect.objectContaining({ canvas_course_id: 1, name: "Course", in_roster: true, term_id: null })],
      p_assignments: [],
      p_partial: status === 403, p_ciphertext: status === 403 ? null : expect.stringMatching(/^v2:/),
    }));
    if (status === 403) {
      expect(counts).toMatchObject({ ok: 0, partial: 1, failed: 0, expired: 0, skipped: 0 });
      expect(profile.last_synced_at).toBe(lastSync);
    } else {
      expect(counts).toMatchObject({ ok: 1, partial: 0 });
      expect(profile.last_synced_at).not.toBe(lastSync);
    }
  });

  it("still syncs a healthy connection and records its success", async () => {
    const { profile } = connection();
    const lastSync = profile.last_synced_at;
    const request = vi.fn(async () => Response.json([]));
    vi.stubGlobal("fetch", request);

    await expect(run()).resolves.toMatchObject({ users: 1, ok: 1, expired: 0, failed: 0 });
    expect(request).toHaveBeenCalled();
    expect(profile.last_synced_at).not.toBe(lastSync);
  });
});

describe("persistent Canvas connection state", () => {
  it("upgrades v1 in the successful sync write and binds it to this connection", async () => {
    const { client, profile } = connection();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toEqual({ ok: true, synced: 0 });
    expect(profile.encrypted_token).toMatch(/^v2:/);
    expect(await decrypt(profile.encrypted_token, context)).toBe("3~fixture");
  });

  it.each(["plaintext", "wrong host"])("requires reconnect before any Canvas request for %s", async scenario => {
    const { client, profile } = connection();
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    profile.encrypted_token = scenario === "plaintext" ? "3~old"
      : await encrypt("3~other", { ...context, host: "other.instructure.com" });

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toMatchObject({ reason: "decrypt_failed" });
    expect(profile.reconnect_required).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("does not overwrite a replacement during a successful v1 fetch", async () => {
    const { client, profile } = connection();
    const replacement = await encrypt("3~new", context);
    vi.stubGlobal("fetch", vi.fn(async () => {
      profile.encrypted_token = replacement;
      profile.connection_version = crypto.randomUUID();
      return Response.json([]);
    }));

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toMatchObject({ reason: "connection_changed" });
    expect(profile.encrypted_token).toBe(replacement);
  });

  it("records a rejected token without advancing the last successful sync", async () => {
    const { client, profile } = connection();
    const lastSync = profile.last_synced_at;
    vi.stubGlobal("fetch", vi.fn(async () => rejected()));

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toMatchObject({ reason: "token_expired" });
    expect(profile.reconnect_required).toBe(true);
    expect(profile.last_synced_at).toBe(lastSync);
    expect(profile.encrypted_token).toBe(legacy);
  });

  it("leaves connection state alone during an outage", async () => {
    const { client, profile } = connection();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toMatchObject({ reason: "canvas_error" });
    expect(profile.reconnect_required).toBe(false);
  });

  it("decrypts the private connection and clears reconnect status after sync", async () => {
    const { client, profile } = connection();
    const lastSync = profile.last_synced_at;
    const stored = await encrypt("3~replacement", context);
    profile.encrypted_token = stored;
    profile.reconnect_required = true;
    const request = vi.fn(async () => Response.json([]));
    vi.stubGlobal("fetch", request);

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toEqual({ ok: true, synced: 0 });
    expect(request).toHaveBeenCalledWith(expect.stringContaining(profile.canvas_host), "3~replacement", expect.any(AbortSignal));
    expect(profile.reconnect_required).toBe(false);
    expect(profile.last_synced_at).not.toBe(lastSync);
    expect(profile.encrypted_token).toBe(stored);
  });

  it("does not flag a replacement token when an older sync finishes", async () => {
    const { client, profile } = connection();
    vi.stubGlobal("fetch", vi.fn(async () => {
      profile.encrypted_token = "3~new";
      profile.connection_version = crypto.randomUUID();
      return rejected();
    }));

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toMatchObject({ reason: "connection_changed" });
    expect(profile.reconnect_required).toBe(false);
  });

  it("does not write coursework fetched with credentials replaced during the Canvas request", async () => {
    const { client, profile, from } = connection();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json([{ id: 1, name: "Chemistry" }]))
      .mockResolvedValueOnce(Response.json([{ course_id: 1, plannable_type: "assignment", plannable_id: 7, plannable: { title: "Lab" } }]))
      .mockImplementationOnce(async () => {
        profile.encrypted_token = "3~new";
        profile.connection_version = crypto.randomUUID();
        return Response.json([]);
      }));

    await expect(syncUserCanvas(client, profile.user_id)).resolves.toMatchObject({ reason: "connection_changed" });
    expect(from.mock.calls).toEqual([["canvas_connections"]]);
  });
});
