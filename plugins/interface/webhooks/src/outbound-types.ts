import type { WebhookPayload } from "./inbound-types.ts";
import type { NetworkGateway } from "@madarch/contract-network";
import type { Logger } from "@madarch/plugin-api";
import type { WebhookDeliveryStore } from "./delivery-store.ts";

export interface WebhookSubscription {
  readonly subscriptionId: string;
  readonly workspaceId: string;
  readonly url: string;
  readonly secret: string;
  readonly events?: readonly string[];
  readonly enabled?: boolean;
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
}

export interface OutboundWebhookEvent {
  readonly eventId: string;
  readonly workspaceId: string;
  readonly eventType: string;
  readonly payload: WebhookPayload;
  readonly occurredAt?: string;
}

export interface OutboundWebhookJob {
  readonly idempotencyKey: string;
  readonly eventId: string;
  readonly subscriptionId: string;
  readonly workspaceId: string;
  readonly eventType: string;
  readonly payload: WebhookPayload;
  readonly occurredAt: string;
  readonly attempt: number;
}

export interface WebhookEnqueueRequest<T> {
  readonly queue: string;
  readonly idempotencyKey: string;
  readonly payload: T;
  readonly runAt?: number;
  readonly attempt?: number;
}

export interface WebhookEnqueueResult {
  readonly enqueued: boolean;
  readonly deduplicated?: boolean;
}

export interface WebhookQueuePort<T = OutboundWebhookJob> {
  enqueue(job: WebhookEnqueueRequest<T>): Promise<WebhookEnqueueResult>;
}

interface InMemoryWebhookQueue<T = OutboundWebhookJob> extends WebhookQueuePort<T> {
  list(): readonly WebhookEnqueueRequest<T>[];
  drain(): WebhookEnqueueRequest<T>[];
}

export interface EnqueueEventResult {
  readonly enqueued: number;
  readonly deduplicated: number;
  readonly skipped: number;
  readonly jobKeys: readonly string[];
}

export interface DeliveryResult {
  readonly status: "delivered" | "retry_scheduled" | "deduplicated" | "in_flight" | "failed";
  readonly idempotencyKey: string;
  readonly attempts: number;
  readonly httpStatus?: number;
  readonly nextRunAt?: number;
  readonly errorCode?: string;
  readonly reason?: string;
}

export interface OutboundWebhookOptions {
  readonly network: NetworkGateway;
  readonly queue: WebhookQueuePort;
  readonly subscriptions: readonly WebhookSubscription[];
  readonly deliveryStore?: WebhookDeliveryStore;
  readonly deliveryLeaseMs?: number;
  readonly now?: () => number;
  readonly log?: Logger;
  readonly defaultMaxAttempts?: number;
  readonly defaultBaseDelayMs?: number;
  readonly defaultMaxDelayMs?: number;
}

export interface OutboundWebhookService {
  enqueueEvent(event: OutboundWebhookEvent): Promise<EnqueueEventResult>;
  deliverJob(job: OutboundWebhookJob): Promise<DeliveryResult>;
}

function assertKeyPart(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("\0")) throw new Error(`Invalid webhook ${label}`);
  return trimmed;
}

export function makeDeliveryIdempotencyKey(eventId: string, subscriptionId: string): string {
  return `${encodeURIComponent(assertKeyPart(eventId, "eventId"))}:${encodeURIComponent(assertKeyPart(subscriptionId, "subscriptionId"))}`;
}

export function computeBackoffMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponent = Math.max(0, Math.floor(attempt) - 1);
  return Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);
}

export function createInMemoryWebhookQueue<T = OutboundWebhookJob>(): InMemoryWebhookQueue<T> {
  const seen = new Set<string>();
  const pending: WebhookEnqueueRequest<T>[] = [];
  return {
    enqueue(job) {
      if (seen.has(job.idempotencyKey)) return Promise.resolve({ enqueued: false, deduplicated: true });
      seen.add(job.idempotencyKey);
      pending.push(job);
      return Promise.resolve({ enqueued: true });
    },
    list: () => [...pending],
    drain: () => pending.splice(0, pending.length),
  };
}
