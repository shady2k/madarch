import { useCallback, useEffect, useRef, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { asRows, type EventFilters, type FeedRequest } from "./feed-data.ts";

export type LiveMode = "live" | "paused";
export type LiveState = Readonly<{
  mode: LiveMode;
  pending: number;
  scrolled: boolean;
  setMode: (mode: LiveMode) => void;
  flush: () => Promise<void>;
  load: (cursor?: string) => Promise<void>;
}>;

const SCROLL_PAUSE_PX = 24;

export function liveCollectionProps(live: LiveState) {
  return {
    liveStream: live.mode,
    liveBuffer: live.pending > 0 ? (live.scrolled ? "scroll" : "paused") : "none",
    liveBufferCount: live.pending,
    onLiveModeChange: live.setMode,
    onLiveFlush: () => {
      void live.flush();
    },
  } as const;
}

export function useLiveFeed(
  ctx: UiComponentContext,
  enabled: boolean,
  request: FeedRequest,
  query: string,
  filters: EventFilters,
): LiveState {
  const [mode, setModeState] = useState<LiveMode>("live");
  const [pending, setPending] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  const modeRef = useRef<LiveMode>("live");
  const scrolledRef = useRef(false);
  const bufferedRef = useRef(new Set<bigint>());
  const requestRef = useRef(request);
  requestRef.current = request;
  const runningRef = useRef(false);
  const queuedRef = useRef(false);

  const updateMode = useCallback((next: LiveMode) => {
    modeRef.current = next;
    setModeState(next);
  }, []);

  const reconcile = useCallback(async () => {
    if (!enabled) return;
    if (runningRef.current) {
      queuedRef.current = true;
      return;
    }
    runningRef.current = true;
    try {
      do {
        queuedRef.current = false;
        const raw = await requestRef.current.refresh();
        if (!raw) continue;
        const fresh = asRows(raw).filter((item) => {
          const seq = BigInt(item.seq);
          return !requestRef.current.state.items.some((known) => BigInt(known.seq) === seq);
        });
        if (modeRef.current === "live" && !scrolledRef.current) {
          requestRef.current.apply(raw);
          bufferedRef.current.clear();
          setPending(0);
        } else if (fresh.length) {
          for (const item of fresh) bufferedRef.current.add(BigInt(item.seq));
          setPending(bufferedRef.current.size);
        }
      } while (queuedRef.current);
    } finally {
      runningRef.current = false;
    }
  }, [enabled]);

  const flush = useCallback(async () => {
    const raw = await requestRef.current.refresh();
    if (raw) requestRef.current.apply(raw);
    bufferedRef.current.clear();
    setPending(0);
    updateMode("live");
    scrolledRef.current = false;
    setScrolled(false);
    ctx.scroll?.to(0);
  }, [ctx, updateMode]);

  const setMode = useCallback(
    (next: LiveMode) => {
      if (next === "live") void flush();
      else updateMode("paused");
    },
    [flush, updateMode],
  );

  const load = useCallback((cursor?: string) => {
    if (cursor) updateMode("paused");
    return requestRef.current.load(cursor);
  }, [updateMode]);

  useEffect(() => {
    if (!enabled || !ctx.subscribeEvent) return;
    return ctx.subscribeEvent(
      "event.log.appended",
      "1.0.0",
      () => {
        void reconcile();
      },
      (source) => {
        if (source === "stream") void reconcile();
      },
    );
  }, [ctx, enabled, reconcile]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onScroll = () => {
      const top = ctx.scroll?.top() ?? window.scrollY;
      const down = top > SCROLL_PAUSE_PX;
      if (down !== scrolledRef.current) {
        scrolledRef.current = down;
        setScrolled(down);
      }
      if (down && modeRef.current === "live") updateMode("paused");
    };
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [ctx, enabled, updateMode]);

  useEffect(() => {
    bufferedRef.current.clear();
    setPending(0);
  }, [query, filters]);

  return { mode, pending, scrolled, setMode, flush, load };
}
