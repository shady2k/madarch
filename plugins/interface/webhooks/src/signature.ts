import { createHmac, timingSafeEqual } from "node:crypto";

export interface WebhookSignatureContext {
  readonly timestampSec: number;
  readonly sourceId: string;
  readonly workspaceId: string;
  readonly routeKey: string;
  readonly deliveryId: string;
  readonly eventType: string;
}

const ENCODER = new TextEncoder();
const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/i;
const CONTROL_CHARS = /[\r\n\0]/;

function toBytes(raw: string | Uint8Array): Uint8Array {
  return typeof raw === "string" ? ENCODER.encode(raw) : raw;
}

function isValidField(value: string): boolean {
  return value.length > 0 && !CONTROL_CHARS.test(value);
}

function isValidContext(ctx: WebhookSignatureContext): boolean {
  if (!Number.isSafeInteger(ctx.timestampSec) || ctx.timestampSec < 0) return false;
  return (
    isValidField(ctx.sourceId) &&
    isValidField(ctx.workspaceId) &&
    isValidField(ctx.routeKey) &&
    isValidField(ctx.deliveryId) &&
    isValidField(ctx.eventType)
  );
}

function writeField(hmac: ReturnType<typeof createHmac>, value: string): void {
  const bytes = ENCODER.encode(value);
  hmac.update(`${String(bytes.byteLength)}:`);
  hmac.update(bytes);
  hmac.update("\n");
}

function computeHex(secret: string, ctx: WebhookSignatureContext, rawBody: string | Uint8Array): string {
  const body = toBytes(rawBody);
  const hmac = createHmac("sha256", secret);
  hmac.update("madarch-webhook-v1\n");
  writeField(hmac, String(ctx.timestampSec));
  writeField(hmac, ctx.sourceId);
  writeField(hmac, ctx.workspaceId);
  writeField(hmac, ctx.routeKey);
  writeField(hmac, ctx.deliveryId);
  writeField(hmac, ctx.eventType);
  hmac.update(`${String(body.byteLength)}:`);
  hmac.update(body);
  return hmac.digest("hex");
}

export function signWebhookPayload(secret: string, ctx: WebhookSignatureContext, rawBody: string | Uint8Array): string {
  if (!secret) throw new Error("Webhook secret must be non-empty");
  if (!isValidContext(ctx)) throw new Error("Invalid webhook signature context");
  return `sha256=${computeHex(secret, ctx, rawBody)}`;
}

export function verifyWebhookSignature(
  secret: string,
  ctx: WebhookSignatureContext,
  rawBody: string | Uint8Array,
  signatureHeader: string,
): boolean {
  if (!secret || !isValidContext(ctx)) return false;
  const match = SIGNATURE_RE.exec(signatureHeader.trim());
  const providedHex = match?.[1]?.toLowerCase();
  if (!providedHex) return false;
  const expectedHex = computeHex(secret, ctx, rawBody);
  const provided = Buffer.from(providedHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (provided.byteLength !== expected.byteLength) return false;
  return timingSafeEqual(provided, expected);
}
