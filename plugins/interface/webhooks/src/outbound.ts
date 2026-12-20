import { NetworkError } from "@madarch/contract-network";
import type { Logger } from "@madarch/plugin-api";
import {
  QUEUE_NAME,
  scheduleRetry,
  sendSignedDelivery,
  type FailureMeta,
  type RetryDefaults,
} from "./outbound-delivery.ts";
import {
  makeDeliveryIdempotencyKey,
  type DeliveryResult,
  type EnqueueEventResult,
  type OutboundWebhookEvent,
  type OutboundWebhookJob,
  type OutboundWebhookOptions,
  type OutboundWebhookService,
  type WebhookSubscription,
} from "./outbound-types.ts";

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 60_000;
const RETRYABLE_NETWORK_CODES = new Set(["TIMEOUT", "NETWORK_ERROR", "DNS_FAILED"]);
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429]);

type Runtime = Readonly<{
  options: OutboundWebhookOptions;
  now: () => number;
  log: Logger;
  defaults: RetryDefaults;
  byId: ReadonlyMap<string, WebhookSubscription>;
  delivered: Set<string>;
}>;

const isRetryableStatus = (status: number): boolean => status >= 500 || RETRYABLE_HTTP_STATUSES.has(status);

function matchesSubscription(sub: WebhookSubscription, event: OutboundWebhookEvent): boolean {
  if (sub.enabled === false || sub.workspaceId !== event.workspaceId) return false;
  return !sub.events || sub.events.includes(event.eventType);
}

const failJob = (job: OutboundWebhookJob, reason: string): DeliveryResult => ({
  status: "failed",
  idempotencyKey: job.idempotencyKey,
  attempts: job.attempt,
  reason,
});

function validateDeliveryJob(
  rt: Runtime,
  job: OutboundWebhookJob,
): { sub: WebhookSubscription; key: string } | DeliveryResult {
  const sub = rt.byId.get(job.subscriptionId);
  if (!sub || sub.enabled === false) return failJob(job, "SUBSCRIPTION_UNAVAILABLE");
  if (sub.workspaceId !== job.workspaceId) return failJob(job, "WORKSPACE_MISMATCH");
  const key = makeDeliveryIdempotencyKey(job.eventId, job.subscriptionId);
  if (job.idempotencyKey !== key) return failJob(job, "IDEMPOTENCY_KEY_MISMATCH");
  return rt.delivered.has(key) ? { status: "deduplicated", idempotencyKey: key, attempts: job.attempt } : { sub, key };
}

async function handleFailure(
  rt: Runtime,
  job: OutboundWebhookJob,
  sub: WebhookSubscription,
  retryable: boolean,
  extra: FailureMeta,
): Promise<DeliveryResult> {
  const canRetry = retryable && job.attempt < (sub.maxAttempts ?? rt.defaults.maxAttempts);
  const result: DeliveryResult = canRetry
    ? await scheduleRetry(rt.options.queue, job, sub, rt.now(), rt.defaults, extra)
    : { status: "failed", idempotencyKey: job.idempotencyKey, attempts: job.attempt, ...extra };
  rt.log.log("webhook.outbound", {
    eventId: job.eventId,
    subscriptionId: sub.subscriptionId,
    workspaceId: job.workspaceId,
    status: result.status,
    attempt: job.attempt,
    ...extra,
  });
  return result;
}

async function enqueueOne(
  rt: Runtime,
  sub: WebhookSubscription,
  event: OutboundWebhookEvent,
  occurredAt: string,
): Promise<{ key: string; enqueued: boolean }> {
  const idempotencyKey = makeDeliveryIdempotencyKey(event.eventId, sub.subscriptionId);
  if (rt.delivered.has(idempotencyKey)) return { key: idempotencyKey, enqueued: false };
  const payload: OutboundWebhookJob = {
    idempotencyKey,
    eventId: event.eventId,
    subscriptionId: sub.subscriptionId,
    workspaceId: event.workspaceId,
    eventType: event.eventType,
    payload: event.payload,
    occurredAt,
    attempt: 1,
  };
  const res = await rt.options.queue.enqueue({ queue: QUEUE_NAME, idempotencyKey, payload, attempt: 1 });
  return { key: idempotencyKey, enqueued: res.enqueued };
}

async function enqueueEvent(rt: Runtime, event: OutboundWebhookEvent): Promise<EnqueueEventResult> {
  const occurredAt = event.occurredAt ?? new Date(rt.now()).toISOString();
  let [enqueued, deduplicated, skipped] = [0, 0, 0];
  const jobKeys: string[] = [];
  for (const sub of rt.options.subscriptions) {
    if (!matchesSubscription(sub, event)) {
      skipped += 1;
      continue;
    }
    const item = await enqueueOne(rt, sub, event, occurredAt);
    jobKeys.push(item.key);
    if (item.enqueued) enqueued += 1;
    else deduplicated += 1;
  }
  return { enqueued, deduplicated, skipped, jobKeys };
}

async function deliverJob(rt: Runtime, job: OutboundWebhookJob): Promise<DeliveryResult> {
  const checked = validateDeliveryJob(rt, job);
  if ("status" in checked) return checked;
  try {
    const status = await sendSignedDelivery(rt.options.network, checked.sub, job, rt.now());
    if (status >= 200 && status < 300) {
      rt.delivered.add(checked.key);
      rt.log.log("webhook.outbound", {
        eventId: job.eventId,
        subscriptionId: checked.sub.subscriptionId,
        workspaceId: job.workspaceId,
        status: "delivered",
        attempt: job.attempt,
        httpStatus: status,
      });
      return { status: "delivered", idempotencyKey: checked.key, attempts: job.attempt, httpStatus: status };
    }
    return await handleFailure(rt, job, checked.sub, isRetryableStatus(status), {
      httpStatus: status,
      reason: `HTTP_${String(status)}`,
    });
  } catch (err) {
    const code = err instanceof NetworkError ? err.code : "NETWORK_ERROR";
    return await handleFailure(rt, job, checked.sub, RETRYABLE_NETWORK_CODES.has(code), {
      errorCode: code,
      reason: code,
    });
  }
}

export function createOutboundWebhookService(options: OutboundWebhookOptions): OutboundWebhookService {
  const rt: Runtime = {
    options,
    now: options.now ?? (() => Date.now()),
    log: options.log ?? { log: () => undefined },
    defaults: {
      maxAttempts: options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      baseDelayMs: options.defaultBaseDelayMs ?? DEFAULT_BASE_DELAY_MS,
      maxDelayMs: options.defaultMaxDelayMs ?? DEFAULT_MAX_DELAY_MS,
    },
    byId: new Map(options.subscriptions.map((sub) => [sub.subscriptionId, sub])),
    delivered: new Set<string>(),
  };
  return Object.freeze({
    enqueueEvent: (event: OutboundWebhookEvent) => enqueueEvent(rt, event),
    deliverJob: (job: OutboundWebhookJob) => deliverJob(rt, job),
  });
}
