import { NetworkError, type NetworkGateway } from "@madarch/contract-network";
import type { Logger } from "@madarch/plugin-api";
import type { WebhookDeliveryStore } from "./delivery-store.ts";
import {
  computeBackoffMs,
  type DeliveryResult,
  type OutboundWebhookJob,
  type WebhookQueuePort,
  type WebhookSubscription,
} from "./outbound-types.ts";
import { signWebhookPayload } from "./signature.ts";

export const QUEUE_NAME = "webhooks.deliver";
const OUTBOUND_SOURCE_ID = "madarch";

export type RetryDefaults = Readonly<{ maxAttempts: number; baseDelayMs: number; maxDelayMs: number }>;
type FailureMeta = Readonly<{ httpStatus?: number; errorCode?: string; reason: string }>;

export function logDelivery(
  log: Logger,
  job: OutboundWebhookJob,
  sub: WebhookSubscription,
  status: DeliveryResult["status"],
  extra: Readonly<Partial<FailureMeta> & { reclaimed?: boolean }>,
): void {
  log.log("webhook.outbound", {
    eventId: job.eventId,
    subscriptionId: sub.subscriptionId,
    workspaceId: job.workspaceId,
    status,
    attempt: job.attempt,
    ...extra,
  });
}

async function scheduleRetry(
  queue: WebhookQueuePort,
  job: OutboundWebhookJob,
  sub: WebhookSubscription,
  nowMs: number,
  defaults: RetryDefaults,
  extra: FailureMeta,
): Promise<DeliveryResult> {
  const base = sub.baseDelayMs ?? defaults.baseDelayMs;
  const max = sub.maxDelayMs ?? defaults.maxDelayMs;
  const nextRunAt = nowMs + computeBackoffMs(job.attempt, base, max);
  const nextAttempt = job.attempt + 1;
  const payload = { ...job, attempt: nextAttempt };
  const idempotencyKey = `${job.idempotencyKey}:retry:${String(nextAttempt)}`;
  await queue.enqueue({ queue: QUEUE_NAME, idempotencyKey, payload, runAt: nextRunAt, attempt: nextAttempt });
  return { status: "retry_scheduled", idempotencyKey: job.idempotencyKey, attempts: job.attempt, nextRunAt, ...extra };
}

export async function finalizeFailure(
  deps: {
    queue: WebhookQueuePort;
    store: WebhookDeliveryStore;
    now: () => number;
    log: Logger;
    defaults: RetryDefaults;
  },
  job: OutboundWebhookJob,
  sub: WebhookSubscription,
  claim: { key: string; token: string },
  retryable: boolean,
  extra: FailureMeta,
): Promise<DeliveryResult> {
  const canRetry = retryable && job.attempt < (sub.maxAttempts ?? deps.defaults.maxAttempts);
  if (!canRetry) {
    await deps.store.markFailed(claim.key, claim.token, deps.now());
    const result: DeliveryResult = { status: "failed", idempotencyKey: claim.key, attempts: job.attempt, ...extra };
    logDelivery(deps.log, job, sub, result.status, extra);
    return result;
  }
  let result: DeliveryResult;
  try {
    result = await scheduleRetry(deps.queue, job, sub, deps.now(), deps.defaults, extra);
  } catch (err) {
    await deps.store.releaseLease(claim.key, claim.token);
    throw err;
  }
  await deps.store.markRetry(claim.key, claim.token, job.attempt + 1, deps.now());
  logDelivery(deps.log, job, sub, result.status, extra);
  return result;
}

function originOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return "";
  }
}

function buildSignedHeaders(
  sub: WebhookSubscription,
  job: OutboundWebhookJob,
  body: string,
  nowMs: number,
): Record<string, string> {
  const timestampSec = Math.floor(nowMs / 1000);
  const ctx = {
    timestampSec,
    sourceId: OUTBOUND_SOURCE_ID,
    workspaceId: job.workspaceId,
    routeKey: job.subscriptionId,
    deliveryId: job.idempotencyKey,
    eventType: job.eventType,
  };
  return {
    "content-type": "application/json",
    "x-madarch-source-id": OUTBOUND_SOURCE_ID,
    "x-madarch-workspace-id": job.workspaceId,
    "x-madarch-delivery-id": job.idempotencyKey,
    "x-madarch-event": job.eventType,
    "x-madarch-timestamp": String(timestampSec),
    "x-madarch-signature": signWebhookPayload(sub.secret, ctx, body),
  };
}

export async function sendSignedDelivery(
  network: NetworkGateway,
  sub: WebhookSubscription,
  job: OutboundWebhookJob,
  nowMs: number,
): Promise<number> {
  const body = JSON.stringify({
    eventId: job.eventId,
    workspaceId: job.workspaceId,
    eventType: job.eventType,
    occurredAt: job.occurredAt,
    payload: job.payload,
  });
  const headers = buildSignedHeaders(sub, job, body, nowMs);
  const res = await network.request({ url: sub.url, method: "POST", headers, body, maxRedirects: 0 });
  if (res.redirects > 0 || originOf(res.url) !== originOf(sub.url)) {
    throw new NetworkError("TOO_MANY_REDIRECTS", "Outbound webhook redirects are disabled");
  }
  return res.status;
}
