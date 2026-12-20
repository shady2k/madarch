import { NetworkError, type NetworkErrorCode } from "@madarch/contract-network";
import type { Logger } from "@madarch/plugin-api";
import { createInMemoryWebhookDeliveryStore, type WebhookDeliveryStore } from "./delivery-store.ts";
import {
  finalizeFailure,
  logDelivery,
  QUEUE_NAME,
  sendSignedDelivery,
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
const DEFAULT_DELIVERY_LEASE_MS = 60_000;
const RETRYABLE_NETWORK_CODES = new Set<NetworkErrorCode>(["TIMEOUT", "NETWORK_ERROR", "DNS_FAILED"]);
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429]);

type Runtime = Readonly<{
  options: OutboundWebhookOptions;
  now: () => number;
  log: Logger;
  defaults: RetryDefaults;
  leaseMs: number;
  byId: ReadonlyMap<string, WebhookSubscription>;
  store: WebhookDeliveryStore;
}>;

const isRetryableStatus = (status: number): boolean => status >= 500 || RETRYABLE_HTTP_STATUSES.has(status);
const matchesSubscription = (sub: WebhookSubscription, event: OutboundWebhookEvent): boolean =>
  sub.enabled !== false &&
  sub.workspaceId === event.workspaceId &&
  (!sub.events || sub.events.includes(event.eventType));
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
  return job.idempotencyKey === key ? { sub, key } : failJob(job, "IDEMPOTENCY_KEY_MISMATCH");
}

async function claimDelivery(
  rt: Runtime,
  job: OutboundWebhookJob,
  key: string,
): Promise<{ token: string; reclaimed: boolean } | DeliveryResult> {
  const claim = await rt.store.claim(key, job.attempt, rt.now(), rt.leaseMs);
  if (claim.outcome === "claimed") return { token: claim.token, reclaimed: claim.reclaimed === true };
  if (claim.outcome === "delivered") return { status: "deduplicated", idempotencyKey: key, attempts: job.attempt };
  if (claim.outcome === "in_flight") return { status: "in_flight", idempotencyKey: key, attempts: job.attempt };
  if (claim.outcome === "stale_attempt") {
    return { status: "deduplicated", idempotencyKey: key, attempts: job.attempt, reason: "STALE_ATTEMPT" };
  }
  return failJob(job, "ALREADY_FAILED");
}

async function enqueueOne(
  rt: Runtime,
  sub: WebhookSubscription,
  event: OutboundWebhookEvent,
  occurredAt: string,
): Promise<{ key: string; enqueued: boolean }> {
  const idempotencyKey = makeDeliveryIdempotencyKey(event.eventId, sub.subscriptionId);
  const status = await rt.store.getStatus?.(idempotencyKey);
  if (status === "delivered" || status === "failed") return { key: idempotencyKey, enqueued: false };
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
  const claimed = await claimDelivery(rt, job, checked.key);
  if ("status" in claimed) return claimed;
  const claim = { key: checked.key, token: claimed.token };
  const deps = { queue: rt.options.queue, store: rt.store, now: rt.now, log: rt.log, defaults: rt.defaults };
  try {
    const status = await sendSignedDelivery(rt.options.network, checked.sub, job, rt.now());
    if (status >= 200 && status < 300) {
      await rt.store.markDelivered(claim.key, claim.token, rt.now());
      logDelivery(rt.log, job, checked.sub, "delivered", { httpStatus: status, reclaimed: claimed.reclaimed });
      return { status: "delivered", idempotencyKey: claim.key, attempts: job.attempt, httpStatus: status };
    }
    return await finalizeFailure(deps, job, checked.sub, claim, isRetryableStatus(status), {
      httpStatus: status,
      reason: `HTTP_${String(status)}`,
    });
  } catch (err) {
    const code: NetworkErrorCode = err instanceof NetworkError ? err.code : "NETWORK_ERROR";
    return await finalizeFailure(deps, job, checked.sub, claim, RETRYABLE_NETWORK_CODES.has(code), {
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
    leaseMs: options.deliveryLeaseMs ?? DEFAULT_DELIVERY_LEASE_MS,
    byId: new Map(options.subscriptions.map((sub) => [sub.subscriptionId, sub])),
    store: options.deliveryStore ?? createInMemoryWebhookDeliveryStore(),
  };
  return Object.freeze({
    enqueueEvent: (event: OutboundWebhookEvent) => enqueueEvent(rt, event),
    deliverJob: (job: OutboundWebhookJob) => deliverJob(rt, job),
  });
}
