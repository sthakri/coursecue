import { describe, it, expect } from "vitest";
import {
  canvasConnectionSchema,
  pushSubscribeSchema,
  pushTestSchema,
} from "@/lib/validations";

describe("canvasConnectionSchema", () => {
  it("normalizes pasted credentials before testing and saving them", () => {
    expect(canvasConnectionSchema.parse({
      token: " 3~abc123\n",
      domain: " https://Canvas.EXAMPLE.edu/courses/123 ",
      timezone: "America/Chicago",
    })).toEqual({ token: "3~abc123", domain: "canvas.example.edu", timezone: "America/Chicago" });
  });

  it("rejects missing token", () => {
    const result = canvasConnectionSchema.safeParse({
      domain: "canvas.example.edu",
      timezone: "UTC",
    });
    expect(result.success).toBe(false);
  });

  it("rejects whitespace-only domains", () => {
    const result = canvasConnectionSchema.safeParse({
      token: "3~abc",
      domain: "  ",
      timezone: "UTC",
    });
    expect(result.success).toBe(false);
  });
});

describe("pushSubscribeSchema", () => {
  it("accepts valid input", () => {
    const result = pushSubscribeSchema.safeParse({
      endpoint: "https://fcm.googleapis.com/fcm/send/123",
      p256dh: "p256dh-key-value",
      auth: "auth-key-value",
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid endpoint URL", () => {
    const result = pushSubscribeSchema.safeParse({
      endpoint: "not-a-url",
      p256dh: "p256dh-key-value",
      auth: "auth-key-value",
    });
    expect(result.success).toBe(false);
  });

  it("rejects missing fields", () => {
    const result = pushSubscribeSchema.safeParse({
      endpoint: "https://fcm.googleapis.com/fcm/send/123",
    });
    expect(result.success).toBe(false);
  });
});

describe("pushTestSchema", () => {
  it("accepts valid endpoint", () => {
    const result = pushTestSchema.safeParse({
      endpoint: "https://fcm.googleapis.com/fcm/send/123",
    });
    expect(result.success).toBe(true);
  });
});
