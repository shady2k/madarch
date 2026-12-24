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
export type DomainFrame = { readonly topic: string; readonly version: string; readonly payload: unknown };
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
          bus.subscribe({ id: crypto.randomUUID(), workspaceId: workspace, topic }, (event) => {
            if (event.version === version && allowed(declaration)) send({ topic, version, payload: event.payload });
            return Promise.resolve();
          }),
        );
      }
    } catch (error) {
      stop();
      throw error;
    }
    return stop;
  };
}
