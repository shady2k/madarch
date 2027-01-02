import {
  platformEvents,
  queue,
  type PlatformEvent,
  type PlatformEvents,
  type Queue,
  type Subscription,
} from "@madarch/contract-queue";
import type { Plugin, ServiceConsumer } from "@madarch/plugin-api";
import { eventLog, eventLogAppended } from "@madarch/contract-event-log";
import { bridgeEventLog, eventPublisher } from "./appended.ts";

const channel = "events" as const;
const EPHEMERAL_PREFIX = "ephemeral:";
const LEGACY_EPHEMERAL_TOPICS = new Set<string>([eventLogAppended.id, "graph.committed", "fill.changed"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isEphemeralDelivery = (topic: string, subscriptionId: string): boolean =>
  subscriptionId.startsWith(EPHEMERAL_PREFIX) ||
  (LEGACY_EPHEMERAL_TOPICS.has(topic) && UUID_PATTERN.test(subscriptionId));
const key = ({ workspaceId, id }: Pick<Subscription, "workspaceId" | "id">): string =>
  JSON.stringify([workspaceId, id]);
const deliverySubscriptionId = ({ id, ephemeral }: Subscription): string =>
  ephemeral && !id.startsWith(EPHEMERAL_PREFIX) ? `${EPHEMERAL_PREFIX}${id}` : id;
const listenerId = (subscriptionId: string): string =>
  subscriptionId.startsWith(EPHEMERAL_PREFIX) ? subscriptionId.slice(EPHEMERAL_PREFIX.length) : subscriptionId;
type Listener = {
  binding: ServiceConsumer;
  subscription: Subscription;
  handler: Parameters<PlatformEvents["subscribe"]>[1];
};
type Listeners = Map<string, Set<Listener>>;
type EventContract = NonNullable<ReturnType<ServiceConsumer["event"]>>;
type Validate = (entry: EventContract, event: PlatformEvent) => void;
type Compile = (schema: NonNullable<EventContract["payloadSchema"]>) => (payload: PlatformEvent["payload"]) => void;
function validator(compile?: Compile): Validate {
  const compiled = new WeakMap<object, ReturnType<Compile>>();
  return ({ eventVersion, payloadSchema }, event) => {
    if (eventVersion !== event.version) throw new Error("Invalid event version");
    if (!payloadSchema) return;
    if (!compile) throw new Error("Event contract validator unavailable");
    const check = compiled.get(payloadSchema) ?? compile(payloadSchema);
    compiled.set(payloadSchema, check);
    check(event.payload);
  };
}

function requireTopic<T>(topic: string, entry?: T): T {
  if (!entry) throw new Error(`Unregistered event topic: ${topic}`);
  return entry;
}
const active = (entry: Listener) => entry.binding.state() === "published";
function ownedDeliveries(listeners: Listeners, binding: ServiceConsumer, event: PlatformEvent, validate: Validate) {
  if (!event.id || !event.workspaceId || !event.topic) throw new Error("Incomplete event identity");
  if (binding.state() !== "published") throw new Error("Event publisher is not active");
  const contract = requireTopic(event.topic, binding.event(event.topic));
  if (contract.owner !== binding.callerId) throw new Error(`Event publication not declared: ${event.topic}`);
  validate(contract, event);
  return [...listeners.values()].flatMap((group) => {
    const entry = [...group].find(active);
    if (!entry || entry.subscription.workspaceId !== event.workspaceId || entry.subscription.topic !== event.topic)
      return [];
    return [{ channel, event, subscriptionId: deliverySubscriptionId(entry.subscription) }];
  });
}
function checkSubscription({ id, workspaceId, topic }: Subscription, binding: ServiceConsumer) {
  if (!id || !workspaceId || !topic) throw new Error("Incomplete subscription identity");
  const state = binding.state();
  if (state === "revoked") throw new Error("Event subscriber is not active");
  const contract = requireTopic(topic, binding.event(topic));
  if (
    !binding.extensions.some(
      (ext) => ext.slot === "event.subscription" && ext.id === topic && ext.eventVersion === contract.eventVersion,
    )
  )
    throw new Error(`Event subscription not declared: ${topic}`);
  return state;
}
function listen(listeners: Listeners, entry: Listener): () => void {
  const { subscription, binding } = entry;
  const state = checkSubscription(subscription, binding);
  const slot = key(subscription);
  const group = listeners.get(slot) ?? new Set<Listener>();
  for (const existing of group) {
    const prior = existing.binding.state();
    if (prior === "revoked") continue;
    if (existing.binding.callerId !== binding.callerId || prior === state)
      throw new Error("Duplicate event subscription");
  }
  group.add(entry);
  listeners.set(slot, group);
  const off = () => {
    binding.signal.removeEventListener("abort", off);
    group.delete(entry);
    if (!group.size && listeners.get(slot) === group) listeners.delete(slot);
  };
  binding.signal.addEventListener("abort", off, { once: true });
  return off;
}
function forPlugin(
  broker: Queue,
  listeners: Listeners,
  listEvents: PlatformEvents["listEvents"],
  binding: ServiceConsumer,
  validate: Validate,
): PlatformEvents {
  return {
    listEvents,
    async emit(event, signal) {
      const live = signal ? AbortSignal.any([binding.signal, signal]) : binding.signal;
      await broker.enqueue(ownedDeliveries(listeners, binding, event, validate), live);
    },
    async stage(transaction, event) {
      await broker.stage(transaction, ownedDeliveries(listeners, binding, event, validate));
    },
    subscribe: ({ id, workspaceId, topic, ephemeral }, handler) =>
      listen(listeners, {
        subscription: { id, workspaceId, topic, ...(ephemeral ? { ephemeral } : {}) },
        handler,
        binding,
      }),
  };
}
function requirePlugin(): never {
  throw new Error("Event operation requires a declared plugin caller");
}

function deliveryHandler(
  listeners: Listeners,
  eventRegistry: PlatformEvents["listEvents"],
  validate: Validate,
): Parameters<Queue["consume"]>[1] {
  return async ({ event, subscriptionId }, signal) => {
    const contract = requireTopic(
      event.topic,
      eventRegistry().find((item) => item.topic === event.topic),
    );
    validate(contract, event);
    const isEphemeral = isEphemeralDelivery(event.topic, subscriptionId);
    const id = listenerId(subscriptionId);
    const group = listeners.get(key({ workspaceId: event.workspaceId, id }));
    const entry = group && [...group].find(active);
    if (
      entry?.subscription.topic !== event.topic ||
      !entry.binding.extensions.some(
        (ext) =>
          ext.slot === "event.subscription" && ext.id === event.topic && ext.eventVersion === contract.eventVersion,
      )
    ) {
      if (isEphemeral) return;
      throw new Error("Event subscription not available");
    }
    const live = AbortSignal.any([entry.binding.signal, signal]);
    live.throwIfAborted();
    await entry.handler(event, live);
  };
}

/** @public */
export function createEvents({
  eventRegistry,
  compile,
}: {
  eventRegistry: PlatformEvents["listEvents"];
  compile?: Compile;
}): Plugin {
  const validate = validator(compile);
  return {
    manifest: {
      version: "0.1.0",
      id: "events",
      requires: [queue],
      optional: [eventLog],
      provides: [{ ...platformEvents, extensions: [eventLogAppended] }],
    },
    setup(ctx) {
      const broker = ctx.get(queue);
      if (!broker) throw new Error("Missing queue service");
      const listeners: Listeners = new Map();
      const publisher = eventPublisher(ctx);
      ctx.effect(() => broker.consume(channel, deliveryHandler(listeners, eventRegistry, validate)));
      ctx.provide(
        platformEvents,
        {
          listEvents: eventRegistry,
          emit: () => Promise.reject(new Error("Event operation requires a declared plugin caller")),
          stage: () => Promise.reject(new Error("Event operation requires a declared plugin caller")),
          subscribe: requirePlugin,
        },
        (binding) => forPlugin(broker, listeners, eventRegistry, binding, validate),
      );
      bridgeEventLog(ctx, async (event, transaction) => {
        const deliveries = ownedDeliveries(listeners, publisher, event, validate);
        if (deliveries.length) await broker.stage(transaction, deliveries);
      });
    },
  };
}
