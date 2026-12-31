import { env } from "@/lib/env";

const ALGO = "AES-GCM";
const IV_LENGTH = 12;
const TAG_LENGTH = 16; // Web Crypto defaults to a 128-bit GCM tag.

async function getKey(): Promise<CryptoKey> {
  // DO NOT CHANGE this derivation without a re-encryption migration:
  // it must stay byte-identical or every stored Canvas token becomes
  // undecryptable. The pinned base64 format (enforced in env.ts) guarantees
  // slice(0,32) is 32 ASCII chars → 32 bytes → AES-256.
  const raw = new TextEncoder().encode(env.ENCRYPTION_KEY.slice(0, 32));
  return crypto.subtle.importKey("raw", raw, { name: ALGO }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export const V2_PREFIX = "v2:";
type TokenContext = { userId: string; host: string };

function additionalData(context: TokenContext | undefined) {
  if (!context?.userId || !context.host) throw new Error("Missing Canvas token context");
  // A fixed-order tuple keeps the owner and host unambiguous.
  return new TextEncoder().encode(JSON.stringify(["v2", context.userId, context.host]));
}

export async function encrypt(plaintext: string, context: TokenContext): Promise<string> {
  const key = await getKey();
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const cipher = await crypto.subtle.encrypt(
    { name: ALGO, iv, additionalData: additionalData(context) },
    key,
    new TextEncoder().encode(plaintext),
  );
  return V2_PREFIX + Buffer.concat([iv, new Uint8Array(cipher)]).toString("base64");
}

export async function decrypt(ciphertext: string, context?: TokenContext): Promise<string> {
  // Legacy v1 stored base64(IV || ciphertext || tag) without a prefix or AAD.
  const v2 = ciphertext.startsWith(V2_PREFIX);
  const payload = v2 ? ciphertext.slice(V2_PREFIX.length) : ciphertext;
  const buf = Buffer.from(payload, "base64");
  // Node's decoder silently skips invalid characters, including version separators.
  if (buf.length <= IV_LENGTH + TAG_LENGTH || buf.toString("base64") !== payload) {
    throw new Error("Invalid Canvas ciphertext");
  }
  const plain = await crypto.subtle.decrypt(
    {
      name: ALGO,
      iv: buf.subarray(0, IV_LENGTH),
      additionalData: v2 ? additionalData(context) : undefined,
    },
    await getKey(),
    buf.subarray(IV_LENGTH),
  );
  return new TextDecoder().decode(plain);
}
