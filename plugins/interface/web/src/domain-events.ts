import type { Operations } from "@madarch/contract-operations";
import type { PlatformEvents } from "@madarch/contract-queue";
import type { ExtensionDeclaration } from "@madarch/plugin-api";

type Declaration = { readonly owner: string; readonly extension: ExtensionDeclaration };
export type DomainHost = {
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

function projectCounts(ops: Operations, operation: string, publish: (payload: unknown) => void, close: () => void) {
  const abort = new AbortController();
  const state = { pending: false };
  let running = false;
  let revision: unknown;
  async function read() {
    const collections = (ops.describeAll?.() ?? []).filter((op) => op.collection).map((op) => op.name);
    const result = await ops.invoke(operation, { collections, withRevision: true }, abort.signal);
    const next = (result as { revision?: unknown } | null)?.revision;
    if (state.pending || abort.signal.aborted || typeof next !== "string" || revision === next) return;
    revision = next;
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
          subscribeTopic(bus, ops, workspace, topic, version, declaration, () => allowed(declaration), send, close),
        );
      }
    } catch (error) {
      stop();
      throw error;
    }
    return stop;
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
) {
  const { countProjection, accessOperation } = extension;
  const counts =
    countProjection && accessOperation
      ? projectCounts(
          ops,
          accessOperation,
          (payload) => {
            if (allowed()) send({ topic: countProjection, version, payload, snapshot: true });
          },
          close,
        )
      : undefined;
  const off = bus.subscribe({ id: crypto.randomUUID(), workspaceId, topic }, (event) => {
    if (event.version !== version || !allowed()) return Promise.resolve();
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
