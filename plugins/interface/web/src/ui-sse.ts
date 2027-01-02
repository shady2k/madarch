import { UI_HOST_RELOAD_MODULE } from "./live-reload-script.ts";
import type { UiContribution } from "@madarch/contract-ui";
import type { DomainFrame, DomainSubscribe } from "./domain-events.ts";
import type { UiUpdateEvent } from "./build-prebuilt.ts";

export type UiEventsSource = {
  readonly prepare?: () => Promise<readonly UiContribution[]>;
  readonly readyEvent: (items?: readonly UiContribution[] | null) => UiUpdateEvent;
  readonly subscribe: (listener: (event: UiUpdateEvent) => void) => () => void;
};

const HEARTBEAT_MS = 15000;
const heartbeat = new TextEncoder().encode(": keepalive\n\n");

export function runSafe(fn: () => void): void {
  try {
    fn();
  } catch {
    /* ignore */
  }
}

function enqueue(c: ReadableStreamDefaultController<Uint8Array>, frame: Uint8Array): boolean {
  try {
    c.enqueue(frame);
    return true;
  } catch {
    return false;
  }
}

function sendSse(
  c: ReadableStreamDefaultController<Uint8Array>,
  enc: TextEncoder,
  ev: string,
  data: UiUpdateEvent | DomainFrame,
): boolean {
  return enqueue(c, enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
}

function safePrepare(fn: () => Promise<readonly UiContribution[]>): Promise<readonly UiContribution[] | null> {
  try {
    return Promise.resolve(fn()).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

function keepAlive(c: ReadableStreamDefaultController<Uint8Array>, close: () => void) {
  return setInterval(() => {
    if ((c.desiredSize ?? 0) > 0 && !enqueue(c, heartbeat)) close();
  }, HEARTBEAT_MS).unref();
}

function createLifecycle(signal: AbortSignal) {
  const subscriptions: (() => void)[] = [];
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = () => {
    closed = true;
    clearInterval(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
    onAbort = undefined;
    for (const off of subscriptions.splice(0)) off();
  };
  const close = (c: ReadableStreamDefaultController<Uint8Array>) => {
    stop();
    runSafe(() => {
      c.close();
    });
  };
  const watch = (c: ReadableStreamDefaultController<Uint8Array>) => {
    onAbort = () => {
      close(c);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  };
  return {
    startHeartbeat: (c: ReadableStreamDefaultController<Uint8Array>) =>
      (timer = keepAlive(c, () => {
        close(c);
      })),
    isClosed: () => closed || signal.aborted,
    setUnsub: (fn: () => void) => {
      if (closed) fn();
      else subscriptions.push(fn);
    },
    stop,
    close,
    watch,
  };
}

function sendInitial(
  c: ReadableStreamDefaultController<Uint8Array>,
  enc: TextEncoder,
  ready: UiUpdateEvent,
  legacy: boolean,
): boolean {
  if (!legacy) return sendSse(c, enc, "ready", ready);
  // Old loaders import changed components. Reuse a declared slot to reload before any registry updates.
  const component = ready.changed.find((item) => item.slot === "component");
  if (component) {
    const changed = [{ ...component, url: UI_HOST_RELOAD_MODULE }];
    sendSse(c, enc, "ui-update", { revision: ready.revision, changed, removed: [] });
  }
  return false;
}

function subscribeFrames(
  c: ReadableStreamDefaultController<Uint8Array>,
  enc: TextEncoder,
  life: ReturnType<typeof createLifecycle>,
  subscribe: DomainSubscribe,
) {
  const close = () => {
    life.close(c);
  };
  life.setUnsub(
    subscribe((data) => {
      if (!sendSse(c, enc, "domain-event", data)) close();
    }, close),
  );
}

function startStream(
  c: ReadableStreamDefaultController<Uint8Array>,
  enc: TextEncoder,
  life: ReturnType<typeof createLifecycle>,
  ui: UiEventsSource,
  items: readonly UiContribution[] | null | undefined,
  legacy: boolean,
  domain?: DomainSubscribe,
) {
  // The ready snapshot supersedes slot deltas raised synchronously while it is taken.
  const initial = { sent: false, invalidateAccess: false };
  if (!legacy) {
    life.setUnsub(
      ui.subscribe((update) => {
        if (!initial.sent) initial.invalidateAccess ||= update.invalidateAccess === true;
        else if (!sendSse(c, enc, "ui-update", update)) life.close(c);
      }),
    );
  }
  if (!legacy && domain) subscribeFrames(c, enc, life, domain);
  const snapshot = ui.readyEvent(items);
  const ready = initial.invalidateAccess ? { ...snapshot, invalidateAccess: true } : snapshot;
  if (life.isClosed() || !sendInitial(c, enc, ready, legacy)) {
    life.close(c);
    return;
  }
  initial.sent = true;
  life.startHeartbeat(c);
}

export function createSseResponse(
  request: Request,
  ui: UiEventsSource,
  baseHeaders: Readonly<Record<string, string>>,
  legacy = false,
  domain?: DomainSubscribe,
): Response {
  const enc = new TextEncoder();
  const life = createLifecycle(request.signal);
  const begin = (c: ReadableStreamDefaultController<Uint8Array>, items?: readonly UiContribution[] | null) => {
    if (life.isClosed()) return;
    try {
      startStream(c, enc, life, ui, items, legacy, domain);
    } catch (error) {
      life.stop();
      c.error(error);
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      if (request.signal.aborted) {
        life.close(c);
        return;
      }
      life.watch(c);
      if (!ui.prepare) {
        begin(c);
        return;
      }
      void safePrepare(ui.prepare).then((items) => {
        begin(c, items);
      });
    },
    cancel: life.stop,
  });
  const sse = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-store" };
  return new Response(stream, { headers: { ...baseHeaders, ...sse } });
}
