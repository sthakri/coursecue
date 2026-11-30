import { afterEach, describe, expect, it, vi } from "vitest";

const generateText = vi.hoisted(() => vi.fn());
vi.mock("ai", () => ({ generateText }));
vi.mock("@ai-sdk/openai", () => ({ createOpenAI: () => ({ chat: () => "fake-model" }) }));
vi.mock("@/lib/env", () => ({ env: { NIM_MODEL: "test" } }));

import { generateProductiveWindowNudge } from "@/lib/nim";

const fallback = "Have a few minutes? Pick one assignment in your planner and take a first step.";

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("study reminder wording", () => {
  it("accepts a short plain-text reminder", async () => {
    const reminder = "Start by reading the instructions for your next assignment.";
    generateText.mockResolvedValue({ text: ` ${reminder} ` });
    await expect(generateProductiveWindowNudge()).resolves.toBe(reminder);
  });

  it.each([
    "",
    "x".repeat(116),
    "Take a first step \u{1F680}",
    "Time to study!",
    "Check your planner.\nPick an assignment.",
    "<b>Time to study</b>",
  ])("uses a safe fallback for invalid model text (%s)", async (text) => {
    generateText.mockResolvedValue({ text });
    await expect(generateProductiveWindowNudge()).resolves.toBe(fallback);
  });

  it("uses the same fallback if the provider is unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    generateText.mockRejectedValue(new Error("Provider unavailable"));
    await expect(generateProductiveWindowNudge()).resolves.toBe(fallback);
  });
});
