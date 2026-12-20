import type { NetworkGateway } from "@madarch/contract-network";
import {
  computeBackoffMs,
  type DeliveryResult,
  type OutboundWebhookJob,
  type WebhookQueuePort,
  type WebhookSubscription,
} from "./outbound-types.ts";
import { signWebhookPayload } from "./signature.ts";

export const QUEUE_NAME = "webhooks.deliver";

export type RetryDefaults = Readonly<{ maxAttempts: number; baseDelayMs: number; maxDelayMs: number }>;
export type FailureMeta = Readonly<{ httpStatus?: number; errorCode?: string; reason: string }>;

export async function scheduleRetry(
  queue: WebhookQueuePort,
  job: OutboundWebhookJob,
  sub: WebhookSubscription,
  nowMs: number,
  defaults: RetryDefaults,
  extra: FailureMeta,
): Promise<DeliveryResult> {
  const base = sub.baseDelayMs ?? defaults.baseDelayMs;
  const max = sub.maxDelayMs ?? defaults.maxDelayMs;
  const delayMs = computeBackoffMs(job.attempt, base, max);
  const nextRunAt = nowMs + delayMs;
  const nextAttempt = job.attempt + 1;
  const payload = { ...job, attempt: nextAttempt };
  const idempotencyKey = `${job.idempotencyKey}:retry:${String(nextAttempt)}`;
  await queue.enqueue({ queue: QUEUE_NAME, idempotencyKey, payload, runAt: nextRunAt, attempt: nextAttempt });
  return { status: "retry_scheduled", idempotencyKey: job.idempotencyKey, attempts: job.attempt, nextRunAt, ...extra };
}

export async function sendSignedDelivery(
  network: NetworkGateway,
  sub: WebhookSubscription,
  job: OutboundWebhookJob,
  nowMs: number,
): Promise<number> {
  const timestampSec = Math.floor(nowMs / 1000);
  const body = JSON.stringify({
    eventId: job.eventId,
    workspaceId: job.workspaceId,
    eventType: job.eventType,
    occurredAt: job.occurredAt,
    payload: job.payload,
  });
  const headers = {
    "content-type": "application/json",
    "x-madarch-delivery-id": job.idempotencyKey,
    "x-madarch-event": job.eventType,
    "x-madarch-timestamp": String(timestampSec),
    "x-madarch-signature": signWebhookPayload(sub.secret, timestampSec, body),
  };
  return (await network.request({ url: sub.url, method: "POST", headers, body })).status;
}
