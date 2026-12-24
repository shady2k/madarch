import {
  platformEvents,
  queue,
  type EventDefinition,
  type EventRegistration,
  type PlatformEvents,
  type Queue,
  type Subscription,
} from "@madarch/contract-queue";
import {
  manifestEvents,
  type Disposable,
  type ManifestEvent,
  type Plugin,
  type PluginManifest,
} from "@madarch/plugin-api";

const channel = "events" as const;
const key = (workspaceId: string, id: string): string => JSON.stringify([workspaceId, id]);
type Listener = { subscription: Subscription; handler: Parameters<PlatformEvents["subscribe"]>[1] };

const trimmed = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
function freezeLocales(locales: EventDefinition["locales"]): EventRegistration["locales"] {
  const entries = Object.entries(locales).map(([lang, entry]) => [
    lang,
    Object.freeze({
      title: entry.title.trim(),
      ...(entry.description !== undefined ? { description: entry.description } : {}),
    }),
  ]);
  return Object.freeze(Object.fromEntries(entries)) as EventRegistration["locales"];
}
function normalizeEventDefinition(def: EventDefinition): EventRegistration {
  const topic = trimmed(def.topic);
  const owner = trimmed(def.owner);
  const enTitle = trimmed(def.locales.en.title);
  if (!topic || !owner || !enTitle) throw new Error("Incomplete event registration");
  return Object.freeze({
    topic,
    owner,
    locales: freezeLocales(def.locales),
    ...(def.description !== undefined ? { description: def.description } : {}),
    triggerable: def.triggerable === true,
  });
}

/** @public */
export function eventsFromManifest(manifest: PluginManifest): readonly EventDefinition[] {
  return manifestEvents([manifest]) as readonly EventDefinition[];
}

function eventRegistrar(
  registered: Map<string, EventRegistration>,
  eventRegistry?: () => EventInputList,
): PlatformEvents["registerEvent"] {
  return (definition) => {
    const entry = normalizeEventDefinition(definition);
    if (registered.has(entry.topic) || eventRegistry?.().some((item) => item.topic === entry.topic))
      throw new Error(`Duplicate event topic: ${entry.topic}`);
    registered.set(entry.topic, entry);
    return () => {
      if (registered.get(entry.topic) === entry) registered.delete(entry.topic);
    };
  };
}

type EventInputList = readonly (EventDefinition | ManifestEvent)[];
interface EventsOptions {
  readonly eventRegistry?: () => EventInputList;
}
function asEventDefinition(def: EventDefinition | ManifestEvent): EventDefinition {
  return def as EventDefinition;
}

function eventCatalogLookup(registered: Map<string, EventRegistration>, eventRegistry?: () => EventInputList) {
  const listEvents = (): readonly EventRegistration[] => {
    const byTopic = new Map<string, EventRegistration>();
    for (const def of eventRegistry?.() ?? []) byTopic.set(def.topic, normalizeEventDefinition(asEventDefinition(def)));
    for (const [topic, entry] of registered) if (!byTopic.has(topic)) byTopic.set(topic, entry);
    return Object.freeze([...byTopic.values()].sort((a, b) => a.topic.localeCompare(b.topic)));
  };
  const assertRegistered = (topic: string): void => {
    const ok = registered.has(topic) || Boolean(eventRegistry?.().some((def) => def.topic === topic));
    if (!ok) throw new Error(`Unregistered event topic: ${topic}`);
  };
  return { listEvents, assertRegistered };
}

function deliveriesForEvent(
  listeners: Map<string, Listener>,
  assertRegistered: (topic: string) => void,
  event: Parameters<PlatformEvents["emit"]>[0],
) {
  if (!event.id || !event.workspaceId || !event.topic) throw new Error("Incomplete event identity");
  assertRegistered(event.topic);
  return [...listeners.values()]
    .filter(({ subscription }) => subscription.workspaceId === event.workspaceId && subscription.topic === event.topic)
    .map(({ subscription }) => ({ channel, event, subscriptionId: subscription.id }));
}

/** @public */
export function createEventService(
  broker: Queue,
  onStop?: (stop: Disposable) => void,
  eventRegistry?: () => EventInputList,
): PlatformEvents {
  const listeners = new Map<string, Listener>();
  const registered = new Map<string, EventRegistration>();
  const { listEvents, assertRegistered } = eventCatalogLookup(registered, eventRegistry);
  const stop = broker.consume(channel, async ({ event, subscriptionId }, signal) => {
    assertRegistered(event.topic);
    const entry = listeners.get(key(event.workspaceId, subscriptionId));
    if (entry?.subscription.topic !== event.topic) throw new Error("Event subscription not available");
    await entry.handler(event, signal);
  });
  onStop?.(stop);
  const deliveriesFor = (event: Parameters<PlatformEvents["emit"]>[0]) =>
    deliveriesForEvent(listeners, assertRegistered, event);
  return {
    registerEvent: eventRegistrar(registered, eventRegistry),
    listEvents,
    emit: (event, signal) => broker.enqueue(deliveriesFor(event), signal),
    stage: (transaction, event) => broker.stage(transaction, deliveriesFor(event)),
    subscribe({ id, workspaceId, topic }, handler) {
      if (!id || !workspaceId || !topic) throw new Error("Incomplete subscription identity");
      assertRegistered(topic);
      const binding = key(workspaceId, id);
      if (listeners.has(binding)) throw new Error("Duplicate event subscription");
      const entry = { subscription: { id, workspaceId, topic }, handler };
      listeners.set(binding, entry);
      return () => {
        if (listeners.get(binding) === entry) listeners.delete(binding);
      };
    },
  };
}

/** @public */
export const createEvents = (options: EventsOptions = {}): Plugin => ({
  manifest: { version: "0.1.0", id: "events", requires: [queue], provides: [platformEvents] },
  setup(ctx) {
    const broker = ctx.get(queue);
    if (!broker) throw new Error("Missing queue service");
    ctx.provide(
      platformEvents,
      createEventService(
        broker,
        (stop) => {
          ctx.effect(() => stop);
        },
        options.eventRegistry,
      ),
    );
  },
});
