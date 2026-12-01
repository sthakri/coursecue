/**
 * Deadline nudge thresholds with catch-up semantics.
 *
 * Buckets partition (0, 13h] by upper bound: the smallest bucket containing
 * the remaining time claims the assignment. If that bucket was already sent,
 * nothing fires — smaller buckets fire later as the deadline approaches.
 * Assignments that appear late (synced mid-window) get exactly the current
 * bucket's nudge instead of being skipped.
 */
export type DeadlineType = "1h" | "6h" | "12h";

export interface DeadlineThreshold {
  type: DeadlineType;
  /** Upper bound of remaining time for this bucket (lower bound = previous bucket's max). */
  maxMs: number;
}

/** Ordered most-specific (smallest window) first. */
const DEADLINE_THRESHOLDS: DeadlineThreshold[] = [
  { type: "1h", maxMs: 90 * 60_000 },
  { type: "6h", maxMs: 7 * 3_600_000 },
  { type: "12h", maxMs: 13 * 3_600_000 },
];

export function pickDeadlineThreshold(
  remainingMs: number,
  alreadySent: ReadonlySet<DeadlineType>,
): DeadlineThreshold | null {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  for (const t of DEADLINE_THRESHOLDS) {
    if (remainingMs > t.maxMs) continue;
    return alreadySent.has(t.type) ? null : t;
  }
  return null;
}

/** Fit Canvas titles in a push without control characters or broken Unicode. */
export function formatAssignmentTitle(title: string): string {
  const printable = title.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Bidi_Control}]/gu, "").trim();
  const characters = Array.from(printable);
  return characters.length > 64 ? `${characters.slice(0, 63).join("").trimEnd()}…` : printable || "An assignment";
}

export function buildDeadlineMessage(
  earliestTitle: string,
  assignmentCount: number,
  earliestDeadline: Date,
  timezone: string,
): string {
  // The push service can queue delivery, so use the deadline itself instead of a countdown.
  const deadline = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: timezone,
  }).format(earliestDeadline);
  const more = assignmentCount > 1 ? ` Plus ${assignmentCount - 1} more in your planner.` : "";
  return `${formatAssignmentTitle(earliestTitle)} is due ${deadline}.${more}`;
}
