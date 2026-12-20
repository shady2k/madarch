import type { ServiceToken } from "@madarch/plugin-api";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface PlatformEvent {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
  readonly payload: JsonValue;
}

export interface Subscription {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
}

export interface Delivery {
  readonly event: PlatformEvent;
  readonly subscriptionId: string;
  readonly channel: string;
  readonly notBefore?: string;
  readonly retryLimit?: number;
}

export type DeliveryHandler = (delivery: Delivery, signal: AbortSignal, attempt: number) => Promise<void>;

export interface Queue {
  /** Durably stage a batch. Repeating the same workspace, event and subscription is a no-op. */
  enqueue(deliveries: readonly Delivery[], signal?: AbortSignal): Promise<void>;
  consume(channel: string, handler: DeliveryHandler): () => void;
}

export interface PlatformEvents {
  emit(event: PlatformEvent, signal?: AbortSignal): Promise<void>;
  /** System registrations only: the host binds the identity to an explicit workspace. */
  subscribe(
    subscription: Subscription,
    handler: (event: PlatformEvent, signal: AbortSignal) => Promise<void>,
  ): () => void;
}

export const queue: ServiceToken<Queue> = { name: "queue", version: "1.0.0" };
export const platformEvents: ServiceToken<PlatformEvents> = { name: "events", version: "1.0.0" };
