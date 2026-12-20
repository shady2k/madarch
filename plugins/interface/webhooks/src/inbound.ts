import type { Logger } from "@madarch/plugin-api";
import type {
  InboundWebhookRequest,
  InboundWebhookResult,
  InboundWebhookRoute,
  VerifiedWebhookEvent,
} from "./inbound-types.ts";
import {
  checkBinding,
  failInbound,
  normalizeHeaders,
  parseAndValidatePayload,
  readDeliveryId,
  verifyTimestampAndSignature,
} from "./inbound-validate.ts";
import { createInMemoryReplayGuard, type ReplayGuard } from "./replay.ts";

export interface InboundWebhookOptions {
  readonly routes: Readonly<Record<string, InboundWebhookRoute>>;
  readonly replayGuard?: ReplayGuard;
  readonly onEvent?: (event: VerifiedWebhookEvent) => void | Promise<void>;
  readonly now?: () => number;
  readonly log?: Logger;
}

export interface InboundWebhookHandler {
  handle(req: InboundWebhookRequest): Promise<InboundWebhookResult>;
}

const DEFAULT_MAX_BODY_BYTES = 262_144;
const DEFAULT_MAX_SKEW_SECONDS = 300;
const ENCODER = new TextEncoder();

function checkReplay(
  replay: ReplayGuard,
  route: InboundWebhookRoute,
  deliveryId: string,
  nowMs: number,
): InboundWebhookResult | undefined {
  const ttlMs = ((route.maxSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS) * 2 + 60) * 1000;
  const key = `${encodeURIComponent(route.sourceId)}:${encodeURIComponent(route.workspaceId)}:${encodeURIComponent(deliveryId)}`;
  const outcome = replay.checkAndRecord(key, nowMs + ttlMs);
  if (outcome === "replay") return failInbound(409, "REPLAY_DETECTED", "Duplicate webhook delivery");
  if (outcome === "full") return failInbound(503, "REPLAY_GUARD_FULL", "Replay protection capacity exceeded");
  return undefined;
}

function buildVerifiedEvent(
  route: InboundWebhookRoute,
  deliveryId: string,
  eventType: string,
  timestamp: number,
  payload: Readonly<Record<string, unknown>>,
  nowMs: number,
): VerifiedWebhookEvent {
  return Object.freeze({
    sourceId: route.sourceId,
    workspaceId: route.workspaceId,
    deliveryId,
    eventType,
    timestamp,
    payload: Object.freeze({ ...payload }),
    receivedAt: new Date(nowMs).toISOString(),
  });
}

function prepareRequest(
  req: InboundWebhookRequest,
  routes: Readonly<Record<string, InboundWebhookRoute>>,
): { route: InboundWebhookRoute; headers: Record<string, string>; rawBytes: Uint8Array } | InboundWebhookResult {
  const route = Object.hasOwn(routes, req.routeKey) ? routes[req.routeKey] : undefined;
  if (!route) return failInbound(404, "ROUTE_NOT_FOUND", "Unknown webhook route");
  const headers = normalizeHeaders(req.headers);
  const bindingErr = checkBinding(route, req, headers);
  if (bindingErr) return bindingErr;
  const rawBytes = typeof req.rawBody === "string" ? ENCODER.encode(req.rawBody) : req.rawBody;
  if (rawBytes.byteLength > (route.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)) {
    return failInbound(413, "BODY_TOO_LARGE", "Webhook payload exceeds size limit");
  }
  return { route, headers, rawBytes };
}

function validateAuthorizedPayload(
  route: InboundWebhookRoute,
  headers: Readonly<Record<string, string>>,
  rawBytes: Uint8Array,
  nowMs: number,
):
  | { timestamp: number; deliveryId: string; eventType: string; payload: Record<string, unknown> }
  | InboundWebhookResult {
  const auth = verifyTimestampAndSignature(route, headers, rawBytes, nowMs);
  if ("ok" in auth) return auth;
  const deliveryId = readDeliveryId(headers);
  if (!deliveryId) return failInbound(400, "MISSING_DELIVERY_ID", "Missing or invalid delivery id");
  const parsed = parseAndValidatePayload(rawBytes, route, headers);
  if ("ok" in parsed) return parsed;
  return { timestamp: auth.timestamp, deliveryId, eventType: parsed.eventType, payload: parsed.payload };
}

function logInboundFailure(log: Logger, route: InboundWebhookRoute, res: InboundWebhookResult): void {
  if (!res.ok) {
    log.log("webhook.inbound", { sourceId: route.sourceId, workspaceId: route.workspaceId, ok: false, code: res.code });
  }
}

async function processInbound(
  req: InboundWebhookRequest,
  options: InboundWebhookOptions,
  replay: ReplayGuard,
  now: () => number,
  log: Logger,
): Promise<InboundWebhookResult> {
  const prepared = prepareRequest(req, options.routes);
  if ("ok" in prepared) return prepared;
  const { route, headers, rawBytes } = prepared;
  const nowMs = now();
  const verified = validateAuthorizedPayload(route, headers, rawBytes, nowMs);
  if ("ok" in verified) {
    logInboundFailure(log, route, verified);
    return verified;
  }
  const replayErr = checkReplay(replay, route, verified.deliveryId, nowMs);
  if (replayErr) return replayErr;
  const event = buildVerifiedEvent(
    route,
    verified.deliveryId,
    verified.eventType,
    verified.timestamp,
    verified.payload,
    nowMs,
  );
  await options.onEvent?.(event);
  log.log("webhook.inbound", {
    sourceId: route.sourceId,
    workspaceId: route.workspaceId,
    deliveryId: event.deliveryId,
    eventType: event.eventType,
    ok: true,
  });
  return { ok: true, status: 202, event };
}

export function createInboundWebhookHandler(options: InboundWebhookOptions): InboundWebhookHandler {
  const replay = options.replayGuard ?? createInMemoryReplayGuard(options.now ? { now: options.now } : {});
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? { log: () => undefined };
  return Object.freeze({
    handle: (req: InboundWebhookRequest) => processInbound(req, options, replay, now, log),
  });
}
