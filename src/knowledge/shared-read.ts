/**
 * One calculation several readers wait for (ALX-2100). A listing that a page, the sidebar's count and a press all read is
 * collected once; the readers are not one reader, though — a page another tab closed says nothing about the tab still
 * open — so the work's life is its readers' together: it ends when the last of them has left, and never because one did.
 */
export interface SharedRead<T> {
  /** The work's own answer, whoever still waits for it. */
  readonly promise: Promise<T>;
  /** A replacement reader needs a fresh walk once the previous readers have cancelled this one. */
  readonly acceptsReaders: boolean;
  /**
   * This reader's wait: its own abort ends this wait at once, and the work only when no reader is left waiting for it.
   */
  join(signal?: AbortSignal): Promise<T>;
  /** Ends the work though readers still wait: nothing else can use the store it reads (a reset, a close). */
  cancel(reason: Error): void;
}

/**
 * `work` starts now, with the abort that ends it; the first reader of the answer is the one that asked.
 */
export function sharedRead<T>(work: (leaving: AbortSignal) => Promise<T>): SharedRead<T> {
  const leaving = new AbortController();
  let waiting = 0;
  const promise = work(leaving.signal);
  // A work every reader left must not become an unhandled failure: each reader still gets its own rejection.
  void promise.catch(() => undefined);
  const end = (reason: Error): void => {
    if (!leaving.signal.aborted) leaving.abort(reason);
  };
  const gone = (): void => {
    waiting -= 1;
    if (waiting === 0) end(new Error('no reader waits for this read any more'));
  };
  return {
    promise,
    get acceptsReaders() { return !leaving.signal.aborted; },
    cancel: (reason: Error) => {
      end(reason);
    },
    join: async (signal?: AbortSignal): Promise<T> => {
      if (signal === undefined) {
        waiting += 1;
        try { return await promise; } finally { gone(); }
      }
      signal.throwIfAborted();
      waiting += 1;
      return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const left = (): void => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', left);
          gone();
          reject(signal.reason as Error);
        };
        signal.addEventListener('abort', left, { once: true });
        void promise.then((value) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', left);
          gone();
          resolve(value);
        }, (error: unknown) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', left);
          gone();
          reject(error as Error);
        });
      });
    },
  };
}
