import { createHmac, timingSafeEqual } from "node:crypto";

const ENCODER = new TextEncoder();
const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/i;

function toBytes(raw: string | Uint8Array): Uint8Array {
  return typeof raw === "string" ? ENCODER.encode(raw) : raw;
}

function computeHex(secret: string, timestampSec: number, rawBody: string | Uint8Array): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(`${String(timestampSec)}.`);
  hmac.update(toBytes(rawBody));
  return hmac.digest("hex");
}

export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string | Uint8Array): string {
  if (!secret) throw new Error("Webhook secret must be non-empty");
  if (!Number.isSafeInteger(timestampSec) || timestampSec < 0) {
    throw new Error("Webhook timestamp must be a non-negative integer");
  }
  return `sha256=${computeHex(secret, timestampSec, rawBody)}`;
}

export function verifyWebhookSignature(
  secret: string,
  timestampSec: number,
  rawBody: string | Uint8Array,
  signatureHeader: string,
): boolean {
  if (!secret || !Number.isSafeInteger(timestampSec) || timestampSec < 0) return false;
  const match = SIGNATURE_RE.exec(signatureHeader.trim());
  const providedHex = match?.[1]?.toLowerCase();
  if (!providedHex) return false;
  const expectedHex = computeHex(secret, timestampSec, rawBody);
  const provided = Buffer.from(providedHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (provided.byteLength !== expected.byteLength) return false;
  return timingSafeEqual(provided, expected);
}
