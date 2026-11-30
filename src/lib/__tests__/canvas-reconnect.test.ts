import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database, TablesUpdate } from "@/database.types";
import { syncUserCanvas } from "@/lib/canvas-sync";

vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/canvas-request", () => ({ canvasRequest: (...args: Parameters<typeof fetch>) => fetch(...args) }));

function connection() {
  const profile = {
    id: "student",
    canvas_connection_version: "f7d1b8b3-9dd6-4a46-9d08-8addcd318ebc",
    canvas_domain: "school.instructure.com",
    canvas_token: "3~old",
    canvas_reconnect_required: false,
    last_synced_at: "2026-11-29T07:00:00.000Z",
  };
  function profileQuery(values?: TablesUpdate<"profiles">) {
    const filters = new Map<keyof typeof profile, string>();
    function matches() {
      return [...filters].every(([column, value]) => profile[column] === value);
    }
    const query = {
      eq: (column: keyof typeof profile, value: string) => {
        filters.set(column, value);
        return query;
      },
      single: async () => ({ data: { ...profile }, error: null }),
      maybeSingle: () => ({ throwOnError: async () => ({ data: matches() ? { id: profile.id } : null }) }),
      select: () => {
        const matched = matches();
        if (matched) Object.assign(profile, values);
        const result = { data: matched ? [{ id: profile.id }] : [], error: null };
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

describe("persistent Canvas connection state", () => {
  it("records a rejected token without advancing the last successful sync", async () => {
    const { client, profile } = connection();
    const lastSync = profile.last_synced_at;
    vi.stubGlobal("fetch", vi.fn(async () => rejected()));

    await expect(syncUserCanvas(client, profile.id)).resolves.toMatchObject({ reason: "token_expired" });
    expect(profile.canvas_reconnect_required).toBe(true);
    expect(profile.last_synced_at).toBe(lastSync);
  });

  it("leaves connection state alone during an outage", async () => {
    const { client, profile } = connection();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(syncUserCanvas(client, profile.id)).resolves.toMatchObject({ reason: "canvas_error" });
    expect(profile.canvas_reconnect_required).toBe(false);
  });

  it("clears a prior reconnect state after a successful sync", async () => {
    const { client, profile } = connection();
    const lastSync = profile.last_synced_at;
    profile.canvas_reconnect_required = true;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));

    await expect(syncUserCanvas(client, profile.id)).resolves.toEqual({ ok: true, synced: 0 });
    expect(profile.canvas_reconnect_required).toBe(false);
    expect(profile.last_synced_at).not.toBe(lastSync);
  });

  it("does not flag a replacement token when an older sync finishes", async () => {
    const { client, profile } = connection();
    vi.stubGlobal("fetch", vi.fn(async () => {
      profile.canvas_token = "3~new";
      profile.canvas_connection_version = crypto.randomUUID();
      return rejected();
    }));

    await expect(syncUserCanvas(client, profile.id)).resolves.toMatchObject({ reason: "connection_changed" });
    expect(profile.canvas_reconnect_required).toBe(false);
  });

  it("does not write coursework fetched with credentials replaced during the Canvas request", async () => {
    const { client, profile, from } = connection();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json([{ id: 1, name: "Chemistry" }]))
      .mockResolvedValueOnce(Response.json([{ course_id: 1, plannable_type: "assignment", plannable_id: 7, plannable: { title: "Lab" } }]))
      .mockImplementationOnce(async () => {
        profile.canvas_token = "3~new";
        profile.canvas_connection_version = crypto.randomUUID();
        return Response.json([]);
      }));

    await expect(syncUserCanvas(client, profile.id)).resolves.toMatchObject({ reason: "connection_changed" });
    expect(from.mock.calls).toEqual([["profiles"], ["profiles"]]);
  });
});
