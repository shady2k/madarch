import {
  platformEvents,
  queue,
  type EventDefinition,
  type EventRegistration,
  type PlatformEvents,
  type Queue,
  type Subscription,
} from "@madarch/contract-queue";
import type { Disposable, Plugin, PluginManifest } from "@madarch/plugin-api";

const channel = "events" as const;
const key = (workspaceId: string, id: string): string => JSON.stringify([workspaceId, id]);
type Listener = { subscription: Subscription; handler: Parameters<PlatformEvents["subscribe"]>[1] };

function normalizeEventDefinition(def: EventDefinition): EventRegistration {
  const topic = typeof def.topic === "string" ? def.topic.trim() : "";
  const owner = typeof def.owner === "string" ? def.owner.trim() : "";
  const enTitle = typeof def.locales?.en?.title === "string" ? def.locales.en.title.trim() : "";
  if (!topic || !owner || !enTitle) throw new Error("Incomplete event registration");
  const locales = Object.freeze(
    Object.fromEntries(
      Object.entries(def.locales).map(([lang, entry]) => [
        lang,
        Object.freeze({
          title: entry.title.trim(),
          ...(entry.description !== undefined ? { description: entry.description } : {}),
        }),
      ]),
    ),
  ) as EventRegistration["locales"];
  return Object.freeze({
    topic,
    owner,
    locales,
    ...(def.description !== undefined ? { description: def.description } : {}),
    triggerable: def.triggerable === true,
  });
}

/** @public */
export function eventsFromManifest(manifest: PluginManifest): readonly EventDefinition[] {
  const result: EventDefinition[] = [];
  for (const cap of manifest.provides) {
    for (const ext of cap.extensions ?? []) {
      if (ext.slot !== "event" || !ext.id || !ext.locales?.en) continue;
      result.push({
        topic: ext.id,
        owner: manifest.id,
        locales: ext.locales as EventDefinition["locales"],
        ...(ext.description !== undefined ? { description: ext.description } : {}),
        triggerable: ext.triggerable === true,
      });
    }
  }
  return result;
}

/** @public */
export function createEventService(broker: Queue, onStop?: (stop: Disposable) => void): PlatformEvents {
  const listeners = new Map<string, Listener>();
  const registered = new Map<string, EventRegistration>();
  const assertRegistered = (topic: string): void => {
    if (!registered.has(topic)) throw new Error(`Unregistered event topic: ${topic}`);
  };
  const stop = broker.consume(channel, async ({ event, subscriptionId }, signal) => {
    assertRegistered(event.topic);
    const entry = listeners.get(key(event.workspaceId, subscriptionId));
    if (entry?.subscription.topic !== event.topic) throw new Error("Event subscription not available");
    await entry.handler(event, signal);
  });
  onStop?.(stop);
  const deliveriesFor = (event: Parameters<PlatformEvents["emit"]>[0]) => {
    if (!event.id || !event.workspaceId || !event.topic) throw new Error("Incomplete event identity");
    assertRegistered(event.topic);
    const targets = [...listeners.values()].filter(
      ({ subscription }) => subscription.workspaceId === event.workspaceId && subscription.topic === event.topic,
    );
    return targets.map(({ subscription }) => ({ channel, event, subscriptionId: subscription.id }));
  };
  return {
    registerEvent(definition) {
      const entry = normalizeEventDefinition(definition);
      if (registered.has(entry.topic)) throw new Error(`Duplicate event topic: ${entry.topic}`);
      registered.set(entry.topic, entry);
      return () => {
        if (registered.get(entry.topic) === entry) registered.delete(entry.topic);
      };
    },
    listEvents() {
      return Object.freeze([...registered.values()].sort((a, b) => a.topic.localeCompare(b.topic)));
    },
    emit(event, signal) {
      return broker.enqueue(deliveriesFor(event), signal);
    },
    stage(transaction, event) {
      return broker.stage(transaction, deliveriesFor(event));
    },
    subscribe(subscription, handler) {
      const { id, workspaceId, topic } = subscription;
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
export const createEvents = (): Plugin => ({
  manifest: { version: "0.1.0", id: "events", requires: [queue], provides: [platformEvents] },
  setup(ctx) {
    const broker = ctx.get(queue);
    if (!broker) throw new Error("Missing queue service");
    ctx.provide(
      platformEvents,
      createEventService(broker, (stop) => {
        ctx.effect(() => stop);
      }),
    );
  },
});
