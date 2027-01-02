import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), send: vi.fn(), generate: vi.fn(), env: { NUDGE_ENABLED: "true" } }));
vi.mock("node:https", () => ({ request: vi.fn() }));
vi.mock("@/lib/crypto", () => ({ decrypt: async () => "synthetic", V2_PREFIX: "v2:" }));
vi.mock("@trigger.dev/sdk", () => ({ queue: (value: unknown) => value, schedules: { task: (value: unknown) => value } }));
vi.mock("@trigger.dev/sdk/v3", () => ({ queue: (value: unknown) => value, schedules: { task: (value: unknown) => value } }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/env", () => ({ env: mocks.env }));
vi.mock("@/lib/webpush", () => ({ sendPushNotification: mocks.send }));
vi.mock("@/lib/nim", () => ({ generateProductiveWindowNudge: mocks.generate }));

import { nudgeEngine } from "@/trigger/nudge-engine";
import { notifyTokenExpired } from "@/trigger/canvas-sync";

const NOW = "2026-10-03T12:00:00.000Z";
const profile = { id: "user", timezone: "UTC", quiet_hours_start: null, quiet_hours_end: null, nudge_paused_until: null, nudge_frequency: "normal" };
const assignment = { reminder_revision: 0, id: "assignment", title: "Homework", due_at: "2026-10-03T13:00:00.000Z" };
type Scenario = {
  afterClaim?: "rescheduled" | "completed" | "dismissed" | "archived" | "paused" | "quiet" | "unsubscribed";
  current?: typeof assignment;
  grouped?: boolean;
  deleteError?: boolean; missingProfile?: boolean; profileError?: boolean; historyError?: boolean; claimError?: boolean; claimLost?: boolean; paused?: boolean; productive?: boolean; quiet?: boolean; overdue?: boolean; reconnected?: boolean };
const device = { user_id: "user", endpoint: "https://fcm.googleapis.com/device", p256dh: "key", auth: "auth" };

// Exercise the actual scheduled run, mocking only integration boundaries. Queries
// retain operation/filter state so failed reads differ from successful empty reads.
function arrange(scenario: Scenario = {}, subscriptions = [{ ...device }]) {
  const current = scenario.current ?? assignment;
  type Log = { assignment_id: string; nudge_type: string; reminder_revision: number };
  const history: Log[] = [];
  const claims = new Set<string>();
  const past = { ...assignment, due_at: "2026-10-03T11:00:00.000Z" };
  const second = { ...assignment, id: "second", title: "Lab" };
  let claimed = false;
  mocks.rpc.mockImplementation((name, args) => {
    if (name === "transition_nudges") {
      if (args.action === "release") {
        const keep = history.filter(row => !args.ids.includes(row.assignment_id));
        history.splice(0, history.length, ...keep);
      }
      return { data: args.ids?.length ?? 0 };
    }
    expect(name).toBe("claim_nudge");
    const key = args.p_type === "productive_window" ? args.p_user_id : args.p_assignment_id;
    if (scenario.claimError) return { error: new Error("Claim failed") };
    if (scenario.claimLost || claims.has(key)) return { data: null };
    claims.add(key);
    claimed = true;
    return { data: "winner" };
  });
  mocks.from.mockImplementation((table: string) => {
    let operation = "read";
    let throwing = false;
    let overdue = false;
    let single = false;
    const filters: Array<[string, unknown]> = [];
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "is", "gt", "gte", "lte", "order", "limit", "range"]) {
      builder[method] = () => builder;
    }
    builder.eq = (key: string, value: unknown) => { filters.push([key, value]); return builder; };
    builder.in = builder.is = builder.eq;
    builder.lt = (column: string, value: string) => {
      if (column === "due_at" && value <= NOW) overdue = true;
      return builder;
    };
    builder.throwOnError = () => { throwing = true; return builder; };
    builder.single = () => { single = true; return builder; };
    builder.maybeSingle = builder.single;
    for (const method of ["insert", "delete"]) builder[method] = () => { operation = method; return builder; };
    let rows: Log[] = [];
    builder.upsert = (values: Log[]) => { operation = "upsert"; rows = values; return builder; };
    builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
      let data: unknown[] = [];
      let error: Error | null = null;
      if (table === "nudge_logs" && operation === "insert") { claimed = true; data = [{ id: "token" }]; }
      const change = claimed ? scenario.afterClaim : undefined;
      if (table === "profiles") {
        const quiet = scenario.quiet || change === "quiet";
        data = scenario.missingProfile ? [] : [{ ...profile, canvas_reconnect_required: !scenario.reconnected, quiet_hours_start: quiet ? 11 : null, quiet_hours_end: quiet ? 13 : null, nudge_paused_until: (scenario.paused || change === "paused") ? "2026-10-04T12:00:00Z" : null }];
        if (scenario.profileError) error = new Error("Preference read failed");
      }
      if (table === "push_subscriptions") {
        if (operation === "delete") {
          if (scenario.deleteError) return resolve({ error: new Error(JSON.stringify(device)) });
          const remaining = subscriptions.filter(row => !filters.every(([key, value]) => row[key as keyof typeof row] === value));
          subscriptions.splice(0, subscriptions.length, ...remaining);
        }
        data = change === "unsubscribed" ? [] : subscriptions.filter(row =>
          filters.every(([key, value]) => row[key as keyof typeof row] === value));
      }
      if (table === "productive_windows" && scenario.productive) data = [{ user_id: "user", day_of_week: 6, hour_of_day: 12, score: 0.1, updated_at: NOW }];
      // Put productive work outside the deadline buckets to isolate its send.
      if (table === "active_assignments") {
        const ids = filters.find(([key]) => key === "id")?.[1];
        if (Array.isArray(ids)) {
          const matches = (key: string, value: unknown) => filters.some(([k, v]) => k === key && v === value);
          if (!matches("user_id", "user")) throw new Error("Missing assignment owner");
          const hidden = change === "archived" || (change === "completed" && matches("is_completed", false)) ||
            (change === "dismissed" && matches("dismissed_at", null));
          if (!hidden && ids.includes(assignment.id)) data = [scenario.overdue ? past : change === "rescheduled" ? { ...current, reminder_revision: 1 } : current];
          if (scenario.grouped && ids.includes(second.id)) data.push(second);
        } else if (overdue && scenario.overdue) {
          data = [past];
        } else if (!overdue && !scenario.overdue && (!scenario.productive || single)) {
          data = scenario.grouped ? [current, second] : [current];
        }
      }
      if (table === "nudge_logs" && operation === "read" && scenario.historyError) error = new Error("History read failed");
      if (table === "nudge_logs" && operation === "read" && !single) data = history;
      if (table === "nudge_logs" && operation === "upsert") {
        claimed = true;
        data = scenario.claimLost ? [] : rows.filter(row => row.reminder_revision === current.reminder_revision)
          .map(row => ({ ...row, id: row.assignment_id }));
        if (!scenario.claimError) history.push(...data as Log[]);
        if (scenario.claimError) error = new Error("Claim write failed");
      }
      return (error && throwing ? Promise.reject(error) : Promise.resolve({ data: error ? null : single ? data[0] ?? null : data, error })).then(resolve, reject);
    };
    return builder;
  });
  return history;
}

const run = () => (nudgeEngine as unknown as { run: () => Promise<unknown> }).run();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.env.NUDGE_ENABLED = "true";
  mocks.send.mockResolvedValue(undefined);
  mocks.generate.mockResolvedValue("Study time");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Canvas token expiry notification safety", () => {
  const notify = () => notifyTokenExpired({ from: mocks.from, rpc: mocks.rpc } as unknown as Parameters<typeof notifyTokenExpired>[0], "user");

  it("does not read preferences or send when notifications are globally disabled", async () => {
    arrange();
    mocks.env.NUDGE_ENABLED = "false";
    await notify();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([{ paused: true }, { quiet: true }, { missingProfile: true }])("respects unavailable/disabled preferences: %j", async scenario => {
    arrange(scenario);
    await notify();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalledWith("nudge_logs");
  });

  it.each([{ profileError: true }, { historyError: true }])("fails closed on a database read error: %j", async scenario => {
    arrange(scenario);
    await expect(notify()).rejects.toThrow();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("sends when preferences permit and no recent notification exists", async () => {
    arrange();
    await notify();
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith(expect.any(Object), "Add a new Canvas access token to resume assignment updates.", "Reconnect Canvas", undefined, undefined, undefined, "canvas-reconnect");
  });

  it("skips the notification if the user has already reconnected", async () => {
    arrange({ reconnected: true });
    await notify();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("scheduled nudge safety", () => {
  it("fails the run before sending when preferences cannot be loaded", async () => {
    arrange({ profileError: true });
    await expect(run()).rejects.toThrow();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([{ missingProfile: true }, { paused: true }, { historyError: true }, { claimError: true }, { claimLost: true }])(
    "does not send deadline nudges when safety preconditions fail: %j", async scenario => {
      arrange(scenario);
      await run();
      expect(mocks.send).not.toHaveBeenCalled();
    },
  );

  it("does not generate or send a productive nudge when history is unavailable", async () => {
    arrange({ productive: true, historyError: true });
    await run();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([
    { type: "productive_window", options: { productive: true }, title: "Time to study" },
    { type: "overdue", options: { overdue: true }, title: "Overdue assignment" },
  ])("only the winning worker sends $type", async ({ type, options, title }) => {
    arrange(options);
    await Promise.all([run(), run()]);
    expect(mocks.rpc.mock.calls.filter(([name]) => name === "claim_nudge")).toEqual(Array(2).fill(["claim_nudge", {
      p_user_id: "user", p_assignment_id: assignment.id, p_type: type,
    }]));
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0][2]).toBe(title);
  });

  it.each([{ productive: true }, { overdue: true }])("fails closed on a claim error: %j", async options => {
    arrange({ ...options, claimError: true });
    await run();
    expect(mocks.rpc.mock.calls.filter(([name]) => name === "claim_nudge")).toHaveLength(1);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each(["completed", "dismissed", "archived", "paused", "quiet", "unsubscribed"] as const)(
    "skips a deadline push when %s after selection", async afterClaim => {
      arrange({ afterClaim });
      await run();
      expect(mocks.send).not.toHaveBeenCalled();
    },
  );

  it.each([{ productive: true }, { overdue: true }])("rechecks claimed work for %j", async options => {
    arrange({ ...options, afterClaim: "completed" });
    await run();
    expect(mocks.rpc.mock.calls.filter(([name]) => name === "claim_nudge")).toHaveLength(1);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rebuilds the group and deep link from remaining work", async () => {
    arrange({ grouped: true, afterClaim: "completed" });
    await run();
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.any(Object), "Lab is due Sat, 1:00 PM UTC.",
      "Assignment due soon", 3600, "second");
  });

  it("skips a reconnect push when paused after claiming", async () => {
    arrange({ afterClaim: "paused" });
    await notifyTokenExpired({ from: mocks.from, rpc: mocks.rpc } as unknown as Parameters<typeof notifyTokenExpired>[0], "user");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rechecks the next device after the first delivery", async () => {
    const devices = [{ ...device }, { ...device, endpoint: device.endpoint + "2" }];
    arrange({}, devices);
    mocks.send.mockImplementationOnce(async () => { devices.pop(); });
    await run();
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("sends 1h again after a week extension and skips unchanged replays", async () => {
    const current = { ...assignment };
    const history = arrange({ current });
    await run();
    await run();
    expect(mocks.send).toHaveBeenCalledOnce();
    current.due_at = "2026-10-10T13:00:00.000Z";
    current.reminder_revision++;
    vi.setSystemTime("2026-10-10T12:00:00.000Z");
    await run();
    await run();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(history.map(row => [row.nudge_type, row.reminder_revision])).toEqual([["1h", 0], ["1h", 1]]);
  });

  it("moves directly from 12h to 1h when the deadline moves earlier", async () => {
    const current = { ...assignment, due_at: "2026-10-03T23:00:00.000Z" };
    const history = arrange({ current });
    await run();
    Object.assign(current, assignment, { reminder_revision: 1 });
    await run();
    expect(history.map(row => row.nudge_type)).toEqual(["12h", "1h"]);
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it("skips a revision changed after claiming even within the same bucket", async () => {
    arrange({ afterClaim: "rescheduled" });
    await run();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("sends a deadline nudge only after successfully claiming it", async () => {
    arrange();
    await run();
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith(expect.any(Object), "Homework is due Sat, 1:00 PM UTC.", "Assignment due soon", 3600, "assignment");
  });

  it("sends a study reminder without sharing coursework with the model", async () => {
    arrange({ productive: true });
    await run();
    expect(mocks.generate).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.send).toHaveBeenCalledWith(expect.any(Object), "Study time", "Time to study", 3600);
  });
});

describe("push claim outcomes", () => {
  it.each([[429, "release"], [500, "release"], [503, "release"], [undefined, "uncertain"], [403, "rejected"]])(
    "settles a provider failure (%s) as %s", async (statusCode, action) => {
      arrange();
      mocks.send.mockRejectedValueOnce({ statusCode });
      await run();
      expect(mocks.rpc).toHaveBeenCalledWith("transition_nudges", { action, ids: [assignment.id] });
      await run();
      await run();
      expect(mocks.send).toHaveBeenCalledTimes(action === "release" ? 2 : 1);
    },
  );

  it("blocks a worker that lost its lease before dispatch", async () => {
    arrange();
    mocks.rpc.mockReturnValueOnce({ data: 0 }).mockReturnValueOnce({ data: 0 });
    await run();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("keeps acceptance when another device rejects the push", async () => {
    arrange({}, [device, { ...device, endpoint: device.endpoint + "2" }]);
    mocks.send.mockRejectedValueOnce({ statusCode: 429 });
    await run();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenCalledWith("transition_nudges", { action: "delivered", ids: [assignment.id] });
  });
});

describe("expired scheduled subscription cleanup", () => {
  const senders = [
    { name: "Canvas token", scenario: {}, run: () => notifyTokenExpired({ from: mocks.from, rpc: mocks.rpc } as unknown as Parameters<typeof notifyTokenExpired>[0], "user") },
    { name: "deadline", scenario: {}, run },
    { name: "productive window", scenario: { productive: true }, run },
    { name: "overdue", scenario: { overdue: true }, run },
  ];

  it.each([404, 410])("reports only the cleanup category on HTTP %i delete failure", async statusCode => {
    arrange({ deleteError: true });
    mocks.send.mockRejectedValue({ statusCode, ...device });
    await run();
    expect(console.error).toHaveBeenCalledExactlyOnceWith("[push] subscription_delete_failed");
  });

  it.each(senders)("removes an unchanged expired device for $name", async sender => {
    const subscriptions = [{ ...device }];
    arrange(sender.scenario, subscriptions);
    mocks.send.mockRejectedValue({ statusCode: 410 });
    await sender.run();
    expect(mocks.send).toHaveBeenCalled();
    expect(subscriptions).toEqual([]);
  });

  it.each(senders)("preserves a device changed during delivery for $name", async sender => {
    for (const change of [{ user_id: "other-user" }, { auth: "new-auth" }, { p256dh: "new-key" }]) {
      const subscriptions = [{ ...device }];
      const replacement = { ...device, ...change };
      arrange(sender.scenario, subscriptions);
      mocks.send.mockImplementation(async () => {
        subscriptions.splice(0, subscriptions.length, replacement);
        throw { statusCode: 410 };
      });
      await sender.run();
      expect(mocks.send).toHaveBeenCalled();
      expect(subscriptions).toEqual([replacement]);
    }
  });
});

it.runIf(process.env.LOAD_PROOF === "1")("synthetic load proof", async () => {
  vi.useRealTimers();
  const { loadProof } = await import("./load-proof");
  await loadProof(async (claim, transition) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    arrange({ overdue: true });
    mocks.rpc.mockImplementation(async (name, args) => {
      if (name === "transition_nudges") return { data: await transition(args) };
      expect(name).toBe("claim_nudge");
      expect(args).toEqual({ p_user_id: "user", p_assignment_id: "assignment", p_type: "overdue" });
      return { data: await claim() || null };
    });
    await Promise.all(Array.from({ length: 12 }, run));
    expect(mocks.rpc.mock.calls.filter(([name]) => name === "claim_nudge")).toHaveLength(12);
    expect(mocks.send).toHaveBeenCalledOnce();
  });
}, 120_000);
