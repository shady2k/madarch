import { FORBIDDEN_HEADERS, FORBIDDEN_KEYS } from "./inbound-rules.ts";
import type {
  InboundWebhookErrorCode,
  InboundWebhookRequest,
  InboundWebhookResult,
  InboundWebhookRoute,
  WebhookJson,
  WebhookPayload,
} from "./inbound-types.ts";
import { verifyWebhookSignature, type WebhookSignatureContext } from "./signature.ts";

const DEFAULT_MAX_SKEW_SECONDS = 300;
const MAX_HEADER_ID_LEN = 200;
const MAX_SCAN_DEPTH = 16;
const DECODER = new TextDecoder("utf-8", { fatal: true });
const CONTROL_CHARS = /[\r\n\0]/;

export const failInbound = (status: number, code: InboundWebhookErrorCode, message: string): InboundWebhookResult => ({
  ok: false,
  status,
  code,
  message,
});

export function normalizeHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) out[key.trim().toLowerCase()] = value;
  return out;
}

const matchesOptional = (actual: WebhookJson | undefined, expected: string): boolean =>
  actual === undefined || actual === expected;
const findForbiddenHeader = (headers: Readonly<Record<string, string>>): string | undefined =>
  Object.keys(headers).find((key) => FORBIDDEN_HEADERS.has(key));
const isValidHeaderId = (value: string): boolean =>
  value.length > 0 && value.length <= MAX_HEADER_ID_LEN && !CONTROL_CHARS.test(value);

export function checkBinding(
  route: InboundWebhookRoute,
  req: InboundWebhookRequest,
  headers: Readonly<Record<string, string>>,
): InboundWebhookResult | undefined {
  const badSrc =
    !matchesOptional(req.sourceId, route.sourceId) || !matchesOptional(headers["x-madarch-source-id"], route.sourceId);
  if (badSrc) return failInbound(403, "SOURCE_MISMATCH", "Webhook source does not match route binding");
  const badWs =
    !matchesOptional(req.workspaceId, route.workspaceId) ||
    !matchesOptional(headers["x-madarch-workspace-id"], route.workspaceId);
  if (badWs) return failInbound(403, "WORKSPACE_MISMATCH", "Webhook workspace does not match route binding");
  const forbidden = findForbiddenHeader(headers);
  return forbidden ? failInbound(403, "FORBIDDEN_HEADER", `Forbidden header: ${forbidden}`) : undefined;
}

function parseTimestamp(headers: Readonly<Record<string, string>>): number | undefined {
  const tsRaw = headers["x-madarch-timestamp"]?.trim() ?? "";
  if (!/^\d+$/.test(tsRaw)) return undefined;
  const timestamp = Number(tsRaw);
  return Number.isSafeInteger(timestamp) ? timestamp : undefined;
}

const trimmedHeader = (headers: Readonly<Record<string, string>>, name: string): string => headers[name]?.trim() ?? "";

function readDeliveryId(headers: Readonly<Record<string, string>>): string | InboundWebhookResult {
  const primary = trimmedHeader(headers, "x-madarch-delivery-id");
  const nonce = trimmedHeader(headers, "x-madarch-nonce");
  if (primary && nonce && primary !== nonce) {
    return failInbound(400, "DELIVERY_ID_MISMATCH", "Conflicting delivery id and nonce headers");
  }
  const deliveryId = primary || nonce;
  return isValidHeaderId(deliveryId)
    ? deliveryId
    : failInbound(400, "MISSING_DELIVERY_ID", "Missing or invalid delivery id");
}

export function readSignedMeta(
  headers: Readonly<Record<string, string>>,
): { deliveryId: string; eventType: string } | InboundWebhookResult {
  const deliveryId = readDeliveryId(headers);
  if (typeof deliveryId !== "string") return deliveryId;
  const eventType = headers["x-madarch-event"]?.trim() ?? "";
  if (!isValidHeaderId(eventType))
    return failInbound(400, "MISSING_EVENT_TYPE", "Missing or invalid event type header");
  return { deliveryId, eventType };
}

export function verifyTimestampAndSignature(
  route: InboundWebhookRoute,
  headers: Readonly<Record<string, string>>,
  meta: Omit<WebhookSignatureContext, "timestampSec">,
  rawBytes: Uint8Array,
  nowMs: number,
): { timestamp: number } | InboundWebhookResult {
  const timestamp = parseTimestamp(headers);
  if (timestamp === undefined) return failInbound(400, "INVALID_TIMESTAMP", "Missing or invalid webhook timestamp");
  const maxSkew = route.maxSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS;
  if (Math.abs(Math.floor(nowMs / 1000) - timestamp) > maxSkew) {
    return failInbound(401, "TIMESTAMP_OUT_OF_WINDOW", "Webhook timestamp outside allowed window");
  }
  const signature = headers["x-madarch-signature"];
  if (!signature) return failInbound(401, "MISSING_SIGNATURE", "Missing webhook signature");
  if (!verifyWebhookSignature(route.secret, { ...meta, timestampSec: timestamp }, rawBytes, signature)) {
    return failInbound(401, "INVALID_SIGNATURE", "Invalid webhook signature");
  }
  return { timestamp };
}

function findForbiddenInArray(items: readonly WebhookJson[], depth: number): string | undefined {
  for (const item of items) {
    const hit = findForbiddenKey(item, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

function findForbiddenKey(value: WebhookJson | undefined, depth: number): string | undefined {
  if (depth > MAX_SCAN_DEPTH) return "<depth-limit>";
  if (Array.isArray(value)) return findForbiddenInArray(value, depth);
  if (typeof value !== "object" || value === null) return undefined;
  const record = value;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) return key;
    const nested = findForbiddenKey(record[key], depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

function decodeJsonObject(rawBytes: Uint8Array): WebhookPayload | undefined {
  try {
    // JSON.parse validates the recursive JSON grammar; the webhook requires an object root.
    const decoded = JSON.parse(DECODER.decode(rawBytes)) as WebhookJson;
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) return undefined;
    return decoded;
  } catch {
    return undefined;
  }
}

function checkPayloadBinding(
  payload: WebhookPayload,
  route: InboundWebhookRoute,
  deliveryId: string,
  eventType: string,
): InboundWebhookResult | undefined {
  if (!matchesOptional(payload.sourceId, route.sourceId) || !matchesOptional(payload.source, route.sourceId)) {
    return failInbound(403, "SOURCE_MISMATCH", "Payload source does not match route binding");
  }
  const badWs =
    !matchesOptional(payload.workspaceId, route.workspaceId) || !matchesOptional(payload.workspace, route.workspaceId);
  if (badWs) return failInbound(403, "WORKSPACE_MISMATCH", "Payload workspace does not match route binding");
  if (!matchesOptional(payload.deliveryId, deliveryId)) {
    return failInbound(400, "DELIVERY_ID_MISMATCH", "Payload deliveryId does not match signed header");
  }
  if (!matchesOptional(payload.eventType, eventType)) {
    return failInbound(400, "EVENT_TYPE_MISMATCH", "Payload eventType does not match signed header");
  }
  return undefined;
}

export function parseAndValidatePayload(
  rawBytes: Uint8Array,
  route: InboundWebhookRoute,
  deliveryId: string,
  eventType: string,
): { payload: WebhookPayload } | InboundWebhookResult {
  const payload = decodeJsonObject(rawBytes);
  if (!payload) return failInbound(400, "INVALID_PAYLOAD", "Webhook body must be a UTF-8 JSON object");
  const forbidden = findForbiddenKey(payload, 0);
  if (forbidden) return failInbound(403, "FORBIDDEN_FIELD", `Forbidden field in webhook payload: ${forbidden}`);
  const bindingErr = checkPayloadBinding(payload, route, deliveryId, eventType);
  if (bindingErr) return bindingErr;
  if (route.allowedEvents && !route.allowedEvents.includes(eventType)) {
    return failInbound(403, "EVENT_NOT_ALLOWED", `Event not allowed for route: ${eventType}`);
  }
  return { payload };
}
