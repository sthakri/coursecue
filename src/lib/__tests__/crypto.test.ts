import { describe, expect, it, vi } from "vitest";
import { decrypt, encrypt } from "@/lib/crypto";

const env = vi.hoisted(() => ({ ENCRYPTION_KEY: "a".repeat(43) + "=" }));
vi.mock("@/lib/env", () => ({ env }));

const owner = { userId: "student", host: "school.instructure.com" };

describe("Canvas token encryption", () => {
  it("round-trips v2 with a fresh IV for each write", async () => {
    const stored = await encrypt("3~fixture", owner);
    expect(stored).toMatch(/^v2:/);
    expect(await decrypt(stored, owner)).toBe("3~fixture");
    expect(await encrypt("3~fixture", owner)).not.toBe(stored);
  });

  it.each([
    ["another owner", { ...owner, userId: "other" }],
    ["another host", { ...owner, host: "other.instructure.com" }],
    ["missing context", undefined],
  ] as const)("rejects v2 with %s", async (_, context) => {
    const stored = await encrypt("3~fixture", owner);
    await expect(decrypt(stored, context)).rejects.toThrow();
  });

  it("rejects a different encryption key", async () => {
    const stored = await encrypt("3~fixture", owner);
    const original = env.ENCRYPTION_KEY;
    try {
      env.ENCRYPTION_KEY = "b".repeat(43) + "=";
      await expect(decrypt(stored, owner)).rejects.toThrow();
    } finally {
      env.ENCRYPTION_KEY = original;
    }
  });

  it("rejects tampering and a stripped or unknown version", async () => {
    const stored = await encrypt("3~fixture", owner);
    const payload = stored.slice(3);
    const bytes = Buffer.from(payload, "base64");
    bytes[12] ^= 1;
    await expect(decrypt("v2:" + bytes.toString("base64"), owner)).rejects.toThrow();
    await expect(decrypt(payload, owner)).rejects.toThrow();
    await expect(decrypt("v3:" + payload, owner)).rejects.toThrow();
  });

  it("reads the pre-v2 AES-GCM format with the original key derivation", async () => {
    // Fixed v1 vector generated independently with Node createCipheriv and a synthetic key.
    const legacy = "BwcHBwcHBwcHBwcHYEZ8qfoUZKAZmeic5f6L8zx47fzqqI9Zcg==";
    expect(await decrypt(legacy)).toBe("3~fixture");
    await expect(decrypt("v2:" + legacy, owner)).rejects.toThrow();
  });

  it.each(["3~plaintext", "ordinary text", "A".repeat(64), "", "v2:bad"])(
    "rejects stored plaintext or malformed input (case %#)", async value => {
      await expect(decrypt(value, owner)).rejects.toThrow();
    },
  );
});
