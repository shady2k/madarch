import { FORBIDDEN_HEADERS, FORBIDDEN_KEYS } from "./inbound-rules.ts";
import type {
  InboundWebhookErrorCode,
  InboundWebhookRequest,
  InboundWebhookResult,
  InboundWebhookRoute,
} from "./inbound-types.ts";
import { verifyWebhookSignature } from "./signature.ts";

const DEFAULT_MAX_SKEW_SECONDS = 300;
const MAX_DELIVERY_ID_LEN = 200;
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

const matchesOptional = (actual: unknown, expected: string): boolean => actual === undefined || actual === expected;

function findForbiddenHeader(headers: Readonly<Record<string, string>>): string | undefined {
  return Object.keys(headers).find((key) => FORBIDDEN_HEADERS.has(key));
}

export function checkBinding(
  route: InboundWebhookRoute,
  req: InboundWebhookRequest,
  headers: Readonly<Record<string, string>>,
): InboundWebhookResult | undefined {
  if (!matchesOptional(req.sourceId ?? headers["x-madarch-source-id"], route.sourceId)) {
    return failInbound(403, "SOURCE_MISMATCH", "Webhook source does not match route binding");
  }
  if (!matchesOptional(req.workspaceId ?? headers["x-madarch-workspace-id"], route.workspaceId)) {
    return failInbound(403, "WORKSPACE_MISMATCH", "Webhook workspace does not match route binding");
  }
  const forbidden = findForbiddenHeader(headers);
  return forbidden ? failInbound(403, "FORBIDDEN_HEADER", `Forbidden header: ${forbidden}`) : undefined;
}

function parseTimestamp(headers: Readonly<Record<string, string>>): number | undefined {
  const tsRaw = headers["x-madarch-timestamp"]?.trim() ?? "";
  if (!/^\d+$/.test(tsRaw)) return undefined;
  const timestamp = Number(tsRaw);
  return Number.isSafeInteger(timestamp) ? timestamp : undefined;
}

const withinWindow = (timestamp: number, nowMs: number, maxSkew: number): boolean =>
  Math.abs(Math.floor(nowMs / 1000) - timestamp) <= maxSkew;

export function verifyTimestampAndSignature(
  route: InboundWebhookRoute,
  headers: Readonly<Record<string, string>>,
  rawBytes: Uint8Array,
  nowMs: number,
): { timestamp: number } | InboundWebhookResult {
  const timestamp = parseTimestamp(headers);
  if (timestamp === undefined) return failInbound(400, "INVALID_TIMESTAMP", "Missing or invalid webhook timestamp");
  const maxSkew = route.maxSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS;
  if (!withinWindow(timestamp, nowMs, maxSkew)) {
    return failInbound(401, "TIMESTAMP_OUT_OF_WINDOW", "Webhook timestamp outside allowed window");
  }
  const signature = headers["x-madarch-signature"];
  if (!signature) return failInbound(401, "MISSING_SIGNATURE", "Missing webhook signature");
  if (!verifyWebhookSignature(route.secret, timestamp, rawBytes, signature)) {
    return failInbound(401, "INVALID_SIGNATURE", "Invalid webhook signature");
  }
  return { timestamp };
}

function findForbiddenInArray(items: readonly unknown[], depth: number): string | undefined {
  for (const item of items) {
    const hit = findForbiddenKey(item, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

function findForbiddenKey(value: unknown, depth: number): string | undefined {
  if (depth > MAX_SCAN_DEPTH) return "<depth-limit>";
  if (Array.isArray(value)) return findForbiddenInArray(value, depth);
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) return key;
    const nested = findForbiddenKey(record[key], depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

function decodeJsonObject(rawBytes: Uint8Array): Record<string, unknown> | undefined {
  try {
    const decoded: unknown = JSON.parse(DECODER.decode(rawBytes));
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) return undefined;
    return decoded as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function checkPayloadBinding(
  payload: Record<string, unknown>,
  route: InboundWebhookRoute,
): InboundWebhookResult | undefined {
  if (!matchesOptional(payload.sourceId ?? payload.source, route.sourceId)) {
    return failInbound(403, "SOURCE_MISMATCH", "Payload source does not match route binding");
  }
  if (!matchesOptional(payload.workspaceId ?? payload.workspace, route.workspaceId)) {
    return failInbound(403, "WORKSPACE_MISMATCH", "Payload workspace does not match route binding");
  }
  return undefined;
}

function resolveEventType(headers: Readonly<Record<string, string>>, payload: Record<string, unknown>): string {
  const fromHeader = headers["x-madarch-event"]?.trim();
  if (fromHeader) return fromHeader;
  return typeof payload.eventType === "string" ? payload.eventType : "";
}

export function parseAndValidatePayload(
  rawBytes: Uint8Array,
  route: InboundWebhookRoute,
  headers: Readonly<Record<string, string>>,
): { payload: Record<string, unknown>; eventType: string } | InboundWebhookResult {
  const payload = decodeJsonObject(rawBytes);
  if (!payload) return failInbound(400, "INVALID_PAYLOAD", "Webhook body must be a UTF-8 JSON object");
  const forbidden = findForbiddenKey(payload, 0);
  if (forbidden) return failInbound(403, "FORBIDDEN_FIELD", `Forbidden field in webhook payload: ${forbidden}`);
  const bindingErr = checkPayloadBinding(payload, route);
  if (bindingErr) return bindingErr;
  const eventType = resolveEventType(headers, payload);
  if (!eventType) return failInbound(400, "INVALID_PAYLOAD", "Missing webhook event type");
  if (route.allowedEvents && !route.allowedEvents.includes(eventType)) {
    return failInbound(403, "EVENT_NOT_ALLOWED", `Event not allowed for route: ${eventType}`);
  }
  return { payload, eventType };
}

export function readDeliveryId(headers: Readonly<Record<string, string>>): string | undefined {
  const value = (headers["x-madarch-delivery-id"] ?? headers["x-madarch-nonce"] ?? "").trim();
  if (!value || value.length > MAX_DELIVERY_ID_LEN || CONTROL_CHARS.test(value)) return undefined;
  return value;
}
