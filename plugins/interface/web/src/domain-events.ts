import { countSnapshotSchema } from "./domain-events.operation-schemas.ts";
import type { Operations } from "@madarch/contract-operations";
import type { PlatformEvents } from "@madarch/contract-queue";
import type { ExtensionDeclaration } from "@madarch/plugin-api";

type Declaration = { readonly owner: string; readonly extension: ExtensionDeclaration };
type Compile = (schema: unknown) => (payload: unknown) => void;
export type DomainHost = {
  readonly compileEventPayload?: Compile;
  readonly eventWorkspace?: () => string | undefined;
  readonly eventSubscriptions?: readonly Declaration[];
  readonly subscribeAccess?: (listener: () => void) => () => void;
  readonly eventSource?: () => PlatformEvents | undefined;
  readonly isUiSlotEnabled?: (owner: string) => boolean;
};
export type DomainFrame = {
  readonly topic: string;
  readonly version: string;
  readonly payload: unknown;
  readonly snapshot?: true;
};
export type DomainSubscribe = (send: (event: DomainFrame) => void, close: () => void) => () => void;

function subscriptions(
  bus: PlatformEvents,
  declarations: readonly Declaration[],
  allowed: (d: Declaration) => boolean,
) {
  const topics = new Map<string, { version: string; declaration: Declaration }>();
  for (const declaration of declarations) {
    const { slot, id, eventVersion } = declaration.extension;
    if (slot !== "event.subscription" || !id || !eventVersion || !allowed(declaration)) continue;
    if (bus.listEvents().some((event) => event.topic === id && event.eventVersion === eventVersion))
      topics.set(id, { version: eventVersion, declaration });
  }
  return topics;
}

type Snapshot = { revision: string; counts: Record<string, number> };
async function readCounts(ops: Operations, operation: string, signal: AbortSignal, check: (value: unknown) => void) {
  const names = (ops.describeAll?.() ?? []).filter((op) => op.collection).map((op) => op.name);
  const batches = Array.from({ length: Math.max(1, Math.ceil(names.length / 256)) }, (_, i) =>
    names.slice(i * 256, (i + 1) * 256),
  );
  const values = await Promise.all(
    batches.map(async (collections) => {
      const value = await ops.invoke(operation, { collections, withRevision: true }, signal);
      check(value);
      return value as Snapshot;
    }),
  );
  const revision = values[0]?.revision;
  if (revision === undefined || values.some((value) => value.revision !== revision)) return undefined;
  return { revision, counts: Object.fromEntries(values.flatMap((value) => Object.entries(value.counts))) };
}

function projectCounts(
  ops: Operations,
  operation: string,
  check: (payload: unknown) => void,
  publish: (payload: unknown) => void,
  close: () => void,
) {
  const abort = new AbortController();
  const state = { pending: false };
  let running = false;
  let revision: unknown;
  async function read() {
    const result = await readCounts(ops, operation, abort.signal, check);
    if (!result || state.pending || abort.signal.aborted || revision === result.revision) return;
    check(result);
    revision = result.revision;
    publish(result);
  }
  async function refresh() {
    state.pending = true;
    if (running) return;
    running = true;
    try {
      while (state.pending && !abort.signal.aborted) {
        state.pending = false;
        await read();
      }
    } catch {
      if (!abort.signal.aborted) close();
    } finally {
      running = false;
    }
  }
  return {
    refresh,
    stop: () => {
      abort.abort();
    },
  };
}

export function subscribeDomain(host: DomainHost, ops: Operations): DomainSubscribe | undefined {
  const workspace = host.eventWorkspace?.();
  const bus = host.eventSource?.();
  if (!bus) return undefined;
  const allowed = ({ owner, extension }: Declaration): boolean =>
    host.eventWorkspace?.() === workspace &&
    host.isUiSlotEnabled?.(owner) !== false &&
    Boolean(extension.accessOperation && ops.describe(extension.accessOperation));
  return (send, close) => {
    const cleanups: (() => void)[] = [];
    const stop = () => {
      for (const off of cleanups.splice(0)) off();
    };
    if (host.subscribeAccess) cleanups.push(host.subscribeAccess(close));
    if (!workspace) return stop;
    try {
      for (const [topic, { version, declaration }] of subscriptions(bus, host.eventSubscriptions ?? [], allowed)) {
        cleanups.push(
          subscribeTopic(
            bus,
            ops,
            workspace,
            topic,
            version,
            declaration,
            () => allowed(declaration),
            send,
            close,
            host.compileEventPayload,
          ),
        );
      }
    } catch (error) {
      stop();
      throw error;
    }
    return stop;
  };
}

type FanoutListener = (event: Parameters<Parameters<PlatformEvents["subscribe"]>[1]>[0]) => Promise<void>;
type FanoutChannel = { readonly listeners: Set<FanoutListener>; readonly off: () => void };
const sharedChannels = new WeakMap<PlatformEvents, Map<string, FanoutChannel>>();

function subscribeShared(
  bus: PlatformEvents,
  workspaceId: string,
  topic: string,
  listener: FanoutListener,
): () => void {
  let byKey = sharedChannels.get(bus);
  if (!byKey) {
    byKey = new Map();
    sharedChannels.set(bus, byKey);
  }
  const channelKey = JSON.stringify([workspaceId, topic]);
  let channel = byKey.get(channelKey);
  if (!channel) {
    const listeners = new Set<FanoutListener>();
    const off = bus.subscribe({ id: `sse:${topic}`, workspaceId, topic, ephemeral: true }, async (event) => {
      await Promise.allSettled([...listeners].map((fn) => fn(event)));
    });
    channel = { listeners, off };
    byKey.set(channelKey, channel);
  }
  const active = channel;
  active.listeners.add(listener);
  return () => {
    active.listeners.delete(listener);
    if (active.listeners.size === 0 && byKey.get(channelKey) === active) {
      byKey.delete(channelKey);
      active.off();
    }
  };
}

function subscribeTopic(
  bus: PlatformEvents,
  ops: Operations,
  workspaceId: string,
  topic: string,
  version: string,
  { extension }: Declaration,
  allowed: () => boolean,
  send: Parameters<DomainSubscribe>[0],
  close: () => void,
  compile?: Compile,
) {
  const { countProjection, accessOperation } = extension;
  const checkEvent = eventCheck(bus, topic, compile);
  const counts =
    countProjection && accessOperation && compile
      ? projectCounts(
          ops,
          accessOperation,
          compile(countSnapshotSchema),
          (payload) => {
            if (allowed()) send({ topic: countProjection, version, payload, snapshot: true });
          },
          close,
        )
      : undefined;
  const off = subscribeShared(bus, workspaceId, topic, (event) => {
    if (event.version !== version || !allowed()) return Promise.resolve();
    checkEvent(event.payload);
    if (counts) return counts.refresh();
    send({ topic, version, payload: event.payload });
    return Promise.resolve();
  });
  if (counts) void counts.refresh();
  return () => {
    counts?.stop();
    off();
  };
}

function eventCheck(bus: PlatformEvents, topic: string, compile?: Compile) {
  const schema = bus.listEvents().find((event) => event.topic === topic)?.payloadSchema;
  if (!schema) return () => {};
  if (!compile) throw new Error("SSE event validator unavailable");
  return compile(schema);
}
