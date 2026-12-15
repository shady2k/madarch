import { useCallback, useLayoutEffect, useMemo } from 'react';

type Read = (signal: AbortSignal) => Promise<void>;

/** Keep one read in flight for this address (or frame key) with the latest requested repeat behind it. */
export function usePageRead(key: string): (read: Read) => void {
  const queue = useMemo(() => ({
    active: null as AbortController | null,
    next: null as Read | null,
  }), [key]);
  useLayoutEffect(() => () => {
    queue.next = null;
    queue.active?.abort();
    queue.active = null;
  }, [queue]);

  return useCallback((read: Read) => {
    if (queue.active !== null) {
      queue.next = read;
      return;
    }
    const controller = new AbortController();
    queue.active = controller;
    const drain = async (): Promise<void> => {
      let next: Read | null = read;
      try {
        while (next !== null && !controller.signal.aborted) {
          await next(controller.signal);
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
