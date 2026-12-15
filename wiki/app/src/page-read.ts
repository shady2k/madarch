import { useCallback, useLayoutEffect, useMemo } from 'react';

type Read = (signal: AbortSignal, background: boolean) => Promise<void>;

interface RequestedRead {
  readonly read: Read;
  readonly background: boolean;
}

/** Keep one read in flight for this address (or frame key) with the latest requested repeat behind it. */
export function usePageRead(key: string): (read: Read, background?: boolean) => void {
  const queue = useMemo(() => ({
    active: null as AbortController | null,
    next: null as RequestedRead | null,
  }), [key]);
  useLayoutEffect(() => () => {
    queue.next = null;
    queue.active?.abort();
    queue.active = null;
  }, [queue]);

  return useCallback((read: Read, background = false) => {
    if (queue.active !== null) {
      // Use the latest request details while keeping any queued reader action in the foreground.
      queue.next = { read, background: background && queue.next?.background !== false };
      return;
    }
    const controller = new AbortController();
    queue.active = controller;
    const drain = async (): Promise<void> => {
      let next: RequestedRead | null = { read, background };
      try {
        while (next !== null && !controller.signal.aborted) {
          await next.read(controller.signal, next.background);
          next = queue.next;
          queue.next = null;
        }
      } finally {
        if (queue.active === controller) queue.active = null;
      }
    };
    void drain();
  }, [queue]);
}
