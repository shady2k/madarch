import type { UiContribution } from "@madarch/contract-ui";
import type { UiUpdateEvent } from "./build-prebuilt.ts";

export type UiEventsSource = {
  readonly prepare?: () => Promise<readonly UiContribution[]>;
  readonly readyEvent: (items?: readonly UiContribution[] | null) => UiUpdateEvent;
  readonly subscribe: (listener: (event: UiUpdateEvent) => void) => () => void;
};

export function runSafe(fn: () => void): void {
  try {
    fn();
  } catch {
    /* ignore */
  }
}

function sendSse(c: ReadableStreamDefaultController<Uint8Array>, enc: TextEncoder, ev: string, data: unknown): boolean {
  try {
    c.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
    return true;
  } catch {
    return false;
  }
}

function safePrepare(fn: () => Promise<readonly UiContribution[]>): Promise<readonly UiContribution[] | null> {
  try {
    return Promise.resolve(fn()).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

function createLifecycle(signal: AbortSignal) {
  let unsub: (() => void) | undefined;
  let closed = false;
  let onAbort: (() => void) | undefined;
  const stop = () => {
    closed = true;
    if (onAbort) signal.removeEventListener("abort", onAbort);
    onAbort = undefined;
    unsub?.();
    unsub = undefined;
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
    isClosed: () => closed || signal.aborted,
    setUnsub: (fn: () => void) => {
      unsub = fn;
    },
    stop,
    close,
    watch,
  };
}

export function createSseResponse(
  request: Request,
  ui: UiEventsSource,
  baseHeaders: Readonly<Record<string, string>>,
): Response {
  const enc = new TextEncoder();
  const life = createLifecycle(request.signal);
  const begin = (c: ReadableStreamDefaultController<Uint8Array>, items?: readonly UiContribution[] | null) => {
    if (life.isClosed() || !sendSse(c, enc, "ready", ui.readyEvent(items))) {
      life.close(c);
      return;
    }
    life.setUnsub(
      ui.subscribe((u) => {
        if (!sendSse(c, enc, "ui-update", u)) life.close(c);
      }),
    );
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
