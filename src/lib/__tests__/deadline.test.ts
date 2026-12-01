import { describe, it, expect } from "vitest";
import {
  pickDeadlineThreshold,
  buildDeadlineMessage,
  formatAssignmentTitle,
} from "@/lib/deadline";

const MIN = 60_000;
const H = 3_600_000;

describe("pickDeadlineThreshold — catch-up bucket selection", () => {
  it("picks 1h when 45 minutes remain", () => {
    expect(pickDeadlineThreshold(45 * MIN, new Set())?.type).toBe("1h");
  });

  it("picks 1h catch-up even when only 25 minutes remain (late sync)", () => {
    expect(pickDeadlineThreshold(25 * MIN, new Set())?.type).toBe("1h");
  });

  it("picks 6h when 5 hours remain", () => {
    expect(pickDeadlineThreshold(5 * H, new Set())?.type).toBe("6h");
  });

  it("picks 6h catch-up at 100 minutes (missed the 12h moment)", () => {
    expect(pickDeadlineThreshold(100 * MIN, new Set())?.type).toBe("6h");
  });

  it("picks 12h when 11 hours remain", () => {
    expect(pickDeadlineThreshold(11 * H, new Set())?.type).toBe("12h");
  });

  it("returns null beyond the 13h outer bound", () => {
    expect(pickDeadlineThreshold(14 * H, new Set())).toBeNull();
  });

  it("returns nothing when the containing bucket was already sent", () => {
    expect(pickDeadlineThreshold(5 * H, new Set(["6h"]))).toBeNull();
  });

  it("does not fire a stale larger bucket after a smaller one already sent", () => {
    // 6h was sent at 7h remaining; now 3h remain — 12h must NOT catch up.
    expect(pickDeadlineThreshold(3 * H, new Set(["6h"]))).toBeNull();
  });

  it("fires a smaller bucket later in the lifecycle after the larger sent", () => {
    expect(pickDeadlineThreshold(45 * MIN, new Set(["12h", "6h"]))?.type).toBe("1h");
  });

  it.each([0, -MIN, Number.NaN])("skips past or invalid deadlines (%s)", (remainingMs) => {
    expect(pickDeadlineThreshold(remainingMs, new Set())).toBeNull();
  });
});

describe("buildDeadlineMessage", () => {
  it("uses a stable local deadline across midnight", () => {
    expect(
      buildDeadlineMessage("Calculus homework", 1, new Date("2026-10-04T05:15:00Z"), "America/Chicago"),
    ).toBe("Calculus homework is due Sun, 12:15 AM CDT.");
  });

  it("anchors a batch to the earliest deadline and counts the remaining assignments", () => {
    expect(
      buildDeadlineMessage("History reading", 3, new Date("2026-10-03T13:00:00Z"), "UTC"),
    ).toBe("History reading is due Sat, 1:00 PM UTC. Plus 2 more in your planner.");
  });

  it("cleans control characters and truncates without splitting a character", () => {
    expect(formatAssignmentTitle("  Lab\n  report\u202E ")).toBe("Lab report");
    expect(formatAssignmentTitle("\u202E")).toBe("An assignment");
    const unicode = "\u{20BB7}";
    expect(formatAssignmentTitle(unicode.repeat(65))).toBe(`${unicode.repeat(63)}…`);
  });
});
