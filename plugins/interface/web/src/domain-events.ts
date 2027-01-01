import { countSnapshotSchema } from "./domain-events.operation-schemas.ts";
import type { Operations } from "@madarch/contract-operations";
import type { PlatformEvent, PlatformEvents } from "@madarch/contract-queue";
import type { ExtensionDeclaration } from "@madarch/plugin-api";

type Declaration = { readonly owner: string; readonly extension: ExtensionDeclaration };
type EventSchema = NonNullable<ReturnType<PlatformEvents["listEvents"]>[number]["payloadSchema"]>;
type Compile = (schema: EventSchema) => (payload: Awaited<ReturnType<Operations["invoke"]>>) => void;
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
  readonly payload: PlatformEvent["payload"] | Snapshot;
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
async function countCollections(ops: Operations, signal: AbortSignal): Promise<string[] | undefined> {
  const all = ops.describeAll?.() ?? [];
  const described = all.filter((op) => op.collection).map((op) => op.name);
  if (!all.some((op) => op.name === "graph.types")) return [...new Set(described)];
  let discovery: unknown;
  try {
    discovery = await ops.invoke("graph.types", {}, signal);
  } catch {
    return undefined;
  }
  const types = discovery && typeof discovery === "object" && "types" in discovery ? discovery.types : undefined;
  if (!Array.isArray(types)) return undefined;
  const discovered = types.flatMap((raw: unknown) => {
    if (!raw || typeof raw !== "object") return [];
    const entry = raw as { type?: unknown; collection?: unknown };
    return typeof entry.type === "string" && entry.collection ? [`${entry.type}.list`] : [];
  });
  return [...new Set([...described, ...discovered])];
}
async function readCounts(ops: Operations, operation: string, signal: AbortSignal, check: ReturnType<Compile>) {
  const names = await countCollections(ops, signal);
  if (!names) return undefined;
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

const isAborted = (signal: AbortSignal) => signal.aborted;
const DISCOVERY_RETRY_MS = 200;
const MAX_DISCOVERY_RETRIES = 3;

function projectCounts(
  ops: Operations,
  operation: string,
  check: ReturnType<Compile>,
  publish: (payload: Snapshot) => void,
  close: () => void,
  authorize: () => Promise<boolean>,
) {
  const abort = new AbortController();
  const state = { pending: false };
  let running = false;
  let revision: Snapshot["revision"] | undefined;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearRetry = () => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  };
  const scheduleRetry = () => {
    if (abort.signal.aborted || retries >= MAX_DISCOVERY_RETRIES) return;
    clearRetry();
    const delay = DISCOVERY_RETRY_MS * 2 ** retries;
    retries += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!abort.signal.aborted) void refresh();
    }, delay);
    retryTimer.unref();
  };
  async function read() {
    if (!(await authorize()) || isAborted(abort.signal)) return;
    const result = await readCounts(ops, operation, abort.signal, check);
    if (!result) {
      if (!state.pending && !abort.signal.aborted) scheduleRetry();
      return;
    }
    retries = 0;
    clearRetry();
    if (state.pending || abort.signal.aborted || revision === result.revision) return;
    revision = result.revision;
    publish(result);
  }
  async function refresh() {
    clearRetry();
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
    }
    running = false;
  }
  return {
    refresh,
    stop: () => {
      clearRetry();
      abort.abort();
    },
  };
}

function monitorAccess(
  verify: (() => Promise<boolean>) | undefined,
  close: () => void,
  cleanups: (() => void)[],
  host: DomainHost,
) {
  addAccessSubscription(host, close, cleanups);
  const authorize = async () => {
    if (!verify || (await verify())) return true;
    close();
    return false;
  };
  if (verify) {
    const timer = setInterval(() => {
      void authorize().catch(close);
    }, 15_000).unref();
    cleanups.push(() => {
      clearInterval(timer);
    });
  }
  return authorize;
}

function subscriptionCleanup() {
  const cleanups: (() => void)[] = [];
  const stop = () => {
    for (const off of cleanups.splice(0)) off();
  };
  return { cleanups, stop };
}

function addAccessSubscription(host: DomainHost, close: () => void, cleanups: (() => void)[]) {
  if (host.subscribeAccess) cleanups.push(host.subscribeAccess(close));
}

export function subscribeDomain(
  host: DomainHost,
  ops: Operations,
  verify?: () => Promise<boolean>,
): DomainSubscribe | undefined {
  const workspace = host.eventWorkspace?.();
  const bus = host.eventSource?.();
  if (!bus || !workspace) return undefined;
  const allowed = ({ owner, extension }: Declaration): boolean =>
    host.eventWorkspace?.() === workspace &&
    host.isUiSlotEnabled?.(owner) !== false &&
    Boolean(extension.accessOperation && ops.describe(extension.accessOperation));
  return (send, close) => {
    const { cleanups, stop } = subscriptionCleanup();
    try {
      const authorize = monitorAccess(verify, close, cleanups, host);
      for (const [topic, { version, declaration }] of subscriptions(bus, host.eventSubscriptions ?? [], allowed)) {
        const sub = subscribeTopic(
          { host, bus, ops, workspaceId: workspace, topic, version, declaration },
          () => allowed(declaration),
          send,
          close,
          host.compileEventPayload,
          authorize,
        );
        cleanups.push(sub);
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
const sharedChannels = new WeakMap<DomainHost, Map<string, FanoutChannel>>();

function subscribeShared(
  host: DomainHost,
  bus: PlatformEvents,
  workspaceId: string,
  topic: string,
  listener: FanoutListener,
): () => void {
  let byKey = sharedChannels.get(host);
  if (!byKey) {
    byKey = new Map();
    sharedChannels.set(host, byKey);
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

type TopicTarget = {
  readonly host: DomainHost;
  readonly bus: PlatformEvents;
  readonly ops: Operations;
  readonly workspaceId: string;
  readonly topic: string;
  readonly version: string;
  readonly declaration: Declaration;
};

function subscribeTopic(
  { host, bus, ops, workspaceId, topic, version, declaration: { extension } }: TopicTarget,
  allowed: () => boolean,
  send: Parameters<DomainSubscribe>[0],
  close: () => void,
  compile: Compile | undefined,
  authorize: () => Promise<boolean>,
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
          authorize,
        )
      : undefined;
  const off = subscribeShared(host, bus, workspaceId, topic, async (event) => {
    if (event.version !== version || !allowed()) return;
    checkEvent(event.payload);
    if (counts) return counts.refresh();
    send({ topic, version, payload: event.payload });
  });
  void counts?.refresh();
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
