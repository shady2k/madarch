export {
  bindEventConsumer,
  parseCapabilityVersions,
  manifestEvents,
  visibleEvents,
  scopedService,
  type ManifestEvent,
} from "./events.ts";
import type { ManifestEvent } from "./events.ts";
import type { Audit } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface PlatformEvent {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
  readonly sourceTopic?: string;
  readonly version?: string;
  readonly payload: JsonValue;
  /** Optional scope key so ephemeral coalescing keeps distinct subjects separate within one topic. */
  readonly coalesceKey?: string;
  readonly cause?: NonNullable<Audit["causedBy"]>;
}

export interface Subscription {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
  /** Ephemeral listeners (e.g. live SSE tabs) are best-effort and skip retries if detached before delivery. */
  readonly ephemeral?: boolean;
}

export type DeliveryChannel = "events" | "automation";

export interface Delivery {
  readonly event: PlatformEvent;
  readonly subscriptionId: string;
  readonly channel: DeliveryChannel;
  readonly notBefore?: string;
  readonly retryLimit?: number;
}

export type DeliveryHandler = (delivery: Delivery, signal: AbortSignal, attempt: number) => Promise<void>;

export interface Queue {
  /** Durably stage a batch. Repeating the same workspace, event and subscription is a no-op. */
  enqueue(deliveries: readonly Delivery[], signal?: AbortSignal): Promise<void>;
  /** Stage inside the caller's live storage transaction; invalid handles fail closed. */
  stage(transaction: symbol, deliveries: readonly Delivery[]): Promise<void>;
  consume(channel: DeliveryChannel, handler: DeliveryHandler): () => void;
}

export interface PlatformEvents {
  emit(event: PlatformEvent, signal?: AbortSignal): Promise<void>;
  /** Use inside the storage transaction that changes domain state. */
  stage(transaction: symbol, event: PlatformEvent): Promise<void>;
  /** A manifest-declared subscription bound to an explicit workspace. */
  subscribe(
    subscription: Subscription,
    handler: (event: PlatformEvent, signal: AbortSignal) => Promise<void>,
  ): () => void;
  /** Read the catalog of currently registered events. */
  listEvents(): readonly ManifestEvent[];
}

export const queue: ServiceToken<Queue> = { name: "queue", version: "1.0.0" };
export const platformEvents: ServiceToken<PlatformEvents> = { name: "events", version: "1.0.0" };
