import { useRef, useSyncExternalStore } from "react";
import { createRequestId, invokeFormWrite, type UiComponentContext } from "@madarch/contract-ui";

interface ObjectWrite {
  readonly type: string;
  readonly action: "update" | "create" | "relation.link" | "relation.unlink";
  readonly input: Readonly<Record<string, unknown>>;
  readonly fragments?: readonly unknown[];
}

type WriteOutcome = Awaited<ReturnType<typeof invokeFormWrite>>;

type PendingWrite<Draft> =
  | { readonly status: "preparing"; readonly draft: Draft }
  | {
      readonly status: "inflight" | "unknown";
      readonly draft: Draft;
      readonly envelope: ReturnType<typeof createWriteEnvelope>;
    };

function freezeTree<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

export function createWriteEnvelope(write: ObjectWrite) {
  return freezeTree({
    operation: "graph.write",
    body: { key: createRequestId(), writes: [structuredClone(write)] },
  });
}

function createPendingWriteStore<Draft>() {
  const entries = new Map<string, PendingWrite<Draft>>();
  const listeners = new Set<() => void>();
  return {
    get: (key: string) => entries.get(key),
    set: (key: string, next: PendingWrite<Draft> | undefined) => {
      if (next) entries.set(key, next);
      else entries.delete(key);
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type PendingWriteStore<Draft = undefined> = ReturnType<typeof createPendingWriteStore<Draft>>;

export function usePendingWriteStore<Draft = undefined>(): PendingWriteStore<Draft> {
  const ref = useRef<PendingWriteStore<Draft> | null>(null);
  ref.current ??= createPendingWriteStore<Draft>();
  return ref.current;
}

export function usePendingWrite<Draft>(store: PendingWriteStore<Draft>, scope: string, context: UiComponentContext) {
  const pending = useSyncExternalStore(
    store.subscribe,
    () => store.get(scope),
    () => undefined,
  );
  return {
    pending,
    busy: pending?.status === "preparing" || pending?.status === "inflight",
    unknown: pending?.status === "unknown",
    discard: () => {
      if (store.get(scope)?.status === "unknown") store.set(scope, undefined);
    },
    submit: (intent?: WriteIntent<Draft>) => submitPendingWrite(store, scope, context, intent),
  };
}

interface WriteIntent<Draft> {
  readonly prepare: () => ObjectWrite | Promise<ObjectWrite>;
  readonly draft: Draft;
}

async function submitPendingWrite<Draft>(
  store: PendingWriteStore<Draft>,
  scope: string,
  context: UiComponentContext,
  intent: WriteIntent<Draft> | undefined,
): Promise<WriteOutcome | undefined> {
  const previous = store.get(scope);
  if (previous && previous.status !== "unknown") return undefined;

  let entry: PendingWrite<Draft>;
  if (previous) {
    entry = { ...previous, status: "inflight" };
  } else {
    if (!intent) return undefined;
    const snapshot = intent.draft;
    store.set(scope, { draft: snapshot, status: "preparing" });
    try {
      entry = { envelope: createWriteEnvelope(await intent.prepare()), draft: snapshot, status: "inflight" };
    } catch {
      store.set(scope, undefined);
      return "rejected";
    }
  }
  store.set(scope, entry);
  const { operation, body } = entry.envelope;
  const outcome = await invokeFormWrite(() => context.invoke(operation, body, context.signal));
  store.set(scope, outcome === "unknown" ? { ...entry, status: "unknown" } : undefined);
  return outcome;
}
