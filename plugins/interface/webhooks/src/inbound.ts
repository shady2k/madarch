import type { WebhookPayload } from "./inbound-types.ts";
import type { Logger } from "@madarch/plugin-api";
import { authorizeInbound } from "./inbound-auth.ts";
import type {
  InboundWebhookAuthorizer,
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
  readSignedMeta,
  verifyTimestampAndSignature,
} from "./inbound-validate.ts";
import { createInMemoryReplayGuard, type ReplayGuard } from "./replay.ts";

export interface InboundWebhookOptions {
  readonly routes: Readonly<Record<string, InboundWebhookRoute>>;
  readonly authorizer?: InboundWebhookAuthorizer;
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

type Prepared = { routeKey: string; route: InboundWebhookRoute; headers: Record<string, string>; rawBytes: Uint8Array };
type Verified = { timestamp: number; deliveryId: string; eventType: string; payload: WebhookPayload };
type Runtime = Readonly<{ options: InboundWebhookOptions; replay: ReplayGuard; now: () => number; log: Logger }>;

function replayKeyAndExpiry(route: InboundWebhookRoute, deliveryId: string, nowMs: number) {
  const ttlMs = ((route.maxSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS) * 2 + 60) * 1000;
  const key = `${encodeURIComponent(route.sourceId)}:${encodeURIComponent(route.workspaceId)}:${encodeURIComponent(deliveryId)}`;
  return { key, expiresAtMs: nowMs + ttlMs };
}

function buildVerifiedEvent(route: InboundWebhookRoute, verified: Verified, nowMs: number): VerifiedWebhookEvent {
  return Object.freeze({
    audit: Object.freeze({
      via: "webhook" as const,
      actor: Object.freeze({ kind: "system" as const, id: route.sourceId, name: route.sourceId }),
      effectivePrincipal: Object.freeze({
        id: route.sourceId,
        revision: "signed-source",
        scope: Object.freeze({ permissions: Object.freeze(["webhook.inbound.receive"]) }),
      }),
    }),
    sourceId: route.sourceId,
    workspaceId: route.workspaceId,
    deliveryId: verified.deliveryId,
    eventType: verified.eventType,
    timestamp: verified.timestamp,
    payload: Object.freeze({ ...verified.payload }),
    receivedAt: new Date(nowMs).toISOString(),
  });
}

function prepareRequest(
  req: InboundWebhookRequest,
  routes: Readonly<Record<string, InboundWebhookRoute>>,
): Prepared | InboundWebhookResult {
  const route = Object.hasOwn(routes, req.routeKey) ? routes[req.routeKey] : undefined;
  if (!route) return failInbound(404, "ROUTE_NOT_FOUND", "Unknown webhook route");
  const headers = normalizeHeaders(req.headers);
  const bindingErr = checkBinding(route, req, headers);
  if (bindingErr) return bindingErr;
  const rawBytes = typeof req.rawBody === "string" ? ENCODER.encode(req.rawBody) : req.rawBody;
  if (rawBytes.byteLength > (route.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)) {
    return failInbound(413, "BODY_TOO_LARGE", "Webhook payload exceeds size limit");
  }
  return { routeKey: req.routeKey, route, headers, rawBytes };
}

function validateAuthorizedPayload(prepared: Prepared, nowMs: number): Verified | InboundWebhookResult {
  const { routeKey, route, headers, rawBytes } = prepared;
  const meta = readSignedMeta(headers);
  if ("ok" in meta) return meta;
  const sigCtx = { routeKey, sourceId: route.sourceId, workspaceId: route.workspaceId, ...meta };
  const auth = verifyTimestampAndSignature(route, headers, sigCtx, rawBytes, nowMs);
  if ("ok" in auth) return auth;
  const parsed = parseAndValidatePayload(rawBytes, route, meta.deliveryId, meta.eventType);
  if ("ok" in parsed) return parsed;
  return { timestamp: auth.timestamp, ...meta, payload: parsed.payload };
}

async function claimReplay(
  replay: ReplayGuard,
  key: string,
  expiresAtMs: number,
): Promise<{ token: string } | InboundWebhookResult> {
  const res = await replay.claim(key, expiresAtMs);
  if (res.outcome === "claimed") return { token: res.token };
  if (res.outcome === "replayed") return failInbound(409, "REPLAY_DETECTED", "Duplicate webhook delivery");
  if (res.outcome === "in_flight") return failInbound(503, "DELIVERY_IN_FLIGHT", "Webhook delivery in progress");
  return failInbound(503, "REPLAY_GUARD_FULL", "Replay protection capacity exceeded");
}

function logOutcome(log: Logger, route: InboundWebhookRoute, res: InboundWebhookResult): void {
  const base = { sourceId: route.sourceId, workspaceId: route.workspaceId };
  if (!res.ok) log.log("webhook.inbound", { ...base, ok: false, code: res.code });
  else
    log.log("webhook.inbound", { ...base, deliveryId: res.event.deliveryId, eventType: res.event.eventType, ok: true });
}

async function dispatchAndCommit(
  rt: Runtime,
  event: VerifiedWebhookEvent,
  claim: { key: string; token: string; expiresAtMs: number },
): Promise<InboundWebhookResult> {
  try {
    await rt.options.onEvent?.(event);
  } catch {
    await rt.replay.releaseClaim(claim.key, claim.token);
    return failInbound(503, "HANDLER_FAILED", "Webhook handler failed");
  }
  try {
    await rt.replay.markCommitted(claim.key, claim.token, claim.expiresAtMs);
  } catch {
    return failInbound(503, "HANDLER_FAILED", "Webhook replay commit failed");
  }
  return { ok: true, status: 202, event };
}

async function processInbound(rt: Runtime, req: InboundWebhookRequest): Promise<InboundWebhookResult> {
  const prepared = prepareRequest(req, rt.options.routes);
  if ("ok" in prepared) return prepared;
  const nowMs = rt.now();
  const verified = validateAuthorizedPayload(prepared, nowMs);
  if ("ok" in verified) {
    logOutcome(rt.log, prepared.route, verified);
    return verified;
  }
  const authErr = await authorizeInbound(rt.options.authorizer, prepared.routeKey, prepared.route, verified);
  if (authErr) {
    logOutcome(rt.log, prepared.route, authErr);
    return authErr;
  }
  const { key, expiresAtMs } = replayKeyAndExpiry(prepared.route, verified.deliveryId, nowMs);
  const claim = await claimReplay(rt.replay, key, expiresAtMs);
  if ("ok" in claim) {
    logOutcome(rt.log, prepared.route, claim);
    return claim;
  }
  const event = buildVerifiedEvent(prepared.route, verified, nowMs);
  const result = await dispatchAndCommit(rt, event, { key, token: claim.token, expiresAtMs });
  logOutcome(rt.log, prepared.route, result);
  return result;
}

export function createInboundWebhookHandler(options: InboundWebhookOptions): InboundWebhookHandler {
  const rt: Runtime = {
    options,
    replay: options.replayGuard ?? createInMemoryReplayGuard(options.now ? { now: options.now } : {}),
    now: options.now ?? (() => Date.now()),
    log: options.log ?? { log: () => undefined },
  };
  return Object.freeze({ handle: (req: InboundWebhookRequest) => processInbound(rt, req) });
}
