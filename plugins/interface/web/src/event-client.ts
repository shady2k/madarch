import type { UiComponentContext } from "@madarch/contract-ui";
import type { DomainFrame } from "./domain-events.ts";

type Subscribe = NonNullable<UiComponentContext["subscribeEvent"]>;
type Subscription = { topic: string; version: string; listener: (payload: unknown) => void; onReady?: () => void };
const subscribers = new Set<Subscription>();
let ready = false;

export const subscribeEvent: Subscribe = (topic, version, listener, onReady) => {
  const sub = { topic, version, listener, ...(onReady ? { onReady } : {}) };
  subscribers.add(sub);
  if (ready && onReady)
    queueMicrotask(() => {
      if (subscribers.has(sub)) onReady();
    });
  return () => {
    subscribers.delete(sub);
  };
};

export function bindEvents(source: EventSource): void {
  source.addEventListener("error", () => {
    ready = false;
  });
  source.addEventListener("ready", () => {
    ready = true;
    for (const sub of [...subscribers]) sub.onReady?.();
  });
  source.addEventListener("domain-event", (message: MessageEvent<string>) => {
    let data: Partial<DomainFrame> | null;
    try {
      data = JSON.parse(message.data) as Partial<DomainFrame> | null;
    } catch {
      return;
    }
    if (!data) return;
    const { topic, version, payload } = data;
    for (const sub of [...subscribers]) if (sub.topic === topic && sub.version === version) sub.listener(payload);
  });
}
