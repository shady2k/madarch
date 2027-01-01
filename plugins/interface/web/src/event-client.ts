import type { UiComponentContext } from "@madarch/contract-ui";
import type { DomainFrame } from "./domain-events.ts";

type Subscribe = NonNullable<UiComponentContext["subscribeEvent"]>;
type Subscription = {
  topic: string;
  version: string;
  listener: (payload: DomainFrame["payload"]) => void;
  onReady?: Parameters<Subscribe>[3];
};
const subscribers = new Set<Subscription>();
let ready = false;
const snapshots = new Map<string, DomainFrame>();

export const subscribeEvent: Subscribe = (topic, version, listener, onReady) => {
  const sub = { topic, version, listener, ...(onReady ? { onReady } : {}) };
  subscribers.add(sub);
  const snapshot = snapshots.get(topic);
  if (snapshot?.version === version)
    queueMicrotask(() => {
      if (subscribers.has(sub) && snapshots.get(topic) === snapshot) listener(snapshot.payload);
    });
  if (ready && onReady)
    queueMicrotask(() => {
      if (subscribers.has(sub)) onReady("snapshot");
    });
  return () => {
    subscribers.delete(sub);
  };
};

export function bindEvents(source: EventSource): void {
  source.addEventListener("error", () => {
    ready = false;
    snapshots.clear();
  });
  source.addEventListener("ready", () => {
    ready = true;
    for (const sub of [...subscribers]) sub.onReady?.("stream");
  });
  source.addEventListener("domain-event", (message: MessageEvent<string>) => {
    const data = decodeFrame(message.data);
    if (!data?.topic || !data.version) return;
    const { topic, version, payload } = data;
    if (data.snapshot === true) snapshots.set(topic, { topic, version, payload });
    for (const sub of [...subscribers]) if (sub.topic === topic && sub.version === version) sub.listener(payload);
  });
}

function decodeFrame(raw: string): (Partial<DomainFrame> & Pick<DomainFrame, "payload">) | null {
  try {
    const frame = JSON.parse(raw) as Partial<DomainFrame> | null;
    if (frame?.payload === undefined) return null;
    return { ...frame, payload: frame.payload };
  } catch {
    return null;
  }
}
