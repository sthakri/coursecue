import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database, TablesUpdate } from "@/database.types";
import { decrypt, encrypt } from "@/lib/crypto";
import { syncUserCanvas } from "@/lib/canvas-sync";
import { canvasSync } from "@/trigger/canvas-sync";

const createServerClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/ssr", () => ({ createServerClient }));
vi.mock("@trigger.dev/sdk", () => ({ queue: vi.fn(), schedules: { task: (config: unknown) => config } }));
vi.mock("@/lib/webpush", () => ({ sendPushNotification: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { ENCRYPTION_KEY: "a".repeat(43) + "=" } }));
vi.mock("@/lib/canvas-request", () => ({ canvasRequest: (...args: Parameters<typeof fetch>) => fetch(...args) }));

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
  function profileQuery(values?: TablesUpdate<"canvas_connections">) {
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
      maybeSingle: () => ({
        data: matches() ? { ...profile } : null, error: null,
        throwOnError: async () => ({ data: matches() ? { ...profile } : null }),
      }),
      select: () => {
        const matched = matches();
        if (matched) Object.assign(profile, values);
        const result = { data: matched ? [{ user_id: profile.user_id }] : [], error: null };
        return { ...result, throwOnError: async () => result };
      },
    };
    return query;
  }
  const from = vi.fn(() => ({ select: () => profileQuery(), update: profileQuery }));
  const client = { from } as unknown as SupabaseClient<Database>;
  return { client, profile, from };
}

const rejected = () => new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("scheduled Canvas sync", () => {
  // Run the real scheduled task with the same connection store used by manual sync.
  const run = () => (canvasSync as unknown as { run: () => Promise<unknown> }).run();

  it("skips an expired connection on later schedules without contacting Canvas", async () => {
    const { client, profile, from } = connection();
    const request = vi.fn(async () => rejected());
    vi.stubGlobal("fetch", request);
    await syncUserCanvas(client, profile.user_id);
    expect(profile.reconnect_required).toBe(true);
    request.mockClear();
    from.mockClear();
    createServerClient.mockReturnValue(client);

    await expect(run()).resolves.toMatchObject({ users: 0, ok: 0, expired: 0, failed: 0 });
    expect(from).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it("rechecks a queued connection flagged after selection without counting another failure", async () => {
    const { client, profile } = connection(() => { profile.reconnect_required = true; });
    createServerClient.mockReturnValue(client);
    const request = vi.fn();
    vi.stubGlobal("fetch", request);

    await expect(run()).resolves.toEqual({ users: 1, ok: 0, partial: 0, expired: 0, skipped: 1, failed: 0 });
    expect(request).not.toHaveBeenCalled();
    expect(profile.reconnect_required).toBe(true);
  });

  it.each([403, 200])("counts course access HTTP %i and stamps only complete runs", async status => {
    const { client, profile } = connection();
    const lastSync = profile.last_synced_at;
    createServerClient.mockReturnValue(client);
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json([{ id: 1, name: "Course" }]))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([], { status })));

    const counts = await run();
    if (status === 403) {
      expect(counts).toMatchObject({ ok: 0, partial: 1, failed: 0, expired: 0, skipped: 0 });
      expect(profile.last_synced_at).toBe(lastSync);
    } else {
      expect(counts).toMatchObject({ ok: 1, partial: 0 });
      expect(profile.last_synced_at).not.toBe(lastSync);
    }
  });

  it("still syncs a healthy connection and records its success", async () => {
    const { client, profile } = connection();
    const lastSync = profile.last_synced_at;
    createServerClient.mockReturnValue(client);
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
    expect(request).toHaveBeenCalledWith(expect.stringContaining(profile.canvas_host), "3~replacement");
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
    expect(from.mock.calls).toEqual([["canvas_connections"], ["canvas_connections"]]);
  });
});
