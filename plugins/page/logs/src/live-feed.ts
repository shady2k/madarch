import { useCallback, useEffect, useRef, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { asRows, type EventFilters, type FeedRequest } from "./feed-types.ts";
import type { EventItem } from "./event-row.tsx";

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

const hasRaw = (raw: unknown): raw is Record<string, unknown> => typeof raw === "object" && raw !== null;

type ApplyTarget = Readonly<{
  request: { current: FeedRequest };
  mode: { current: LiveMode };
  scrolled: { current: boolean };
  buffered: { current: Map<bigint, EventItem> };
  setPending: (count: number) => void;
}>;

function freshRows(request: FeedRequest, raw: unknown): EventItem[] {
  const known = new Set(request.state.items.map((item) => BigInt(item.seq)));
  return asRows(raw).filter((item) => !known.has(BigInt(item.seq)));
}

function applyRefresh(raw: unknown, target: ApplyTarget): void {
  const { request, mode, scrolled, buffered, setPending } = target;
  if (!hasRaw(raw)) return;
  if (mode.current === "live" && !scrolled.current) {
    request.current.apply(raw);
    buffered.current.clear();
    setPending(0);
    return;
  }
  const fresh = freshRows(request.current, raw);
  if (!fresh.length) return;
  for (const item of fresh) buffered.current.set(BigInt(item.seq), item);
  setPending(buffered.current.size);
}

function useReconcile(
  enabled: boolean,
  requestRef: { current: FeedRequest },
  modeRef: { current: LiveMode },
  scrolledRef: { current: boolean },
  bufferedRef: { current: Map<bigint, EventItem> },
  setPending: (count: number) => void,
) {
  const runningRef = useRef(false);
  const queuedRef = useRef(false);
  const queued = () => queuedRef.current;
  return useCallback(async () => {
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
        if (hasRaw(raw)) {
          const target = {
            request: requestRef,
            mode: modeRef,
            scrolled: scrolledRef,
            buffered: bufferedRef,
            setPending,
          };
          applyRefresh(raw, target);
        }
      } while (queued());
    } finally {
      runningRef.current = false;
    }
  }, [enabled, requestRef, modeRef, scrolledRef, bufferedRef, setPending]);
}

function useLiveStateCore(query: string, filters: EventFilters) {
  const [mode, setModeState] = useState<LiveMode>("live");
  const [pending, setPending] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  const modeRef = useRef<LiveMode>("live");
  const scrolledRef = useRef(false);
  const bufferedRef = useRef(new Map<bigint, EventItem>());
  const updateMode = useCallback((next: LiveMode) => {
    modeRef.current = next;
    setModeState(next);
  }, []);
  useEffect(() => {
    bufferedRef.current.clear();
    setPending(0);
  }, [query, filters]);
  return { mode, pending, scrolled, setPending, setScrolled, modeRef, scrolledRef, bufferedRef, updateMode };
}

type LiveCore = ReturnType<typeof useLiveStateCore>;

function useLiveActions(ctx: UiComponentContext, core: LiveCore, requestRef: { current: FeedRequest }) {
  const { bufferedRef, scrolledRef, setPending, setScrolled, updateMode } = core;
  const flush = useCallback(async () => {
    const buffered = [...bufferedRef.current.values()];
    if (buffered.length) {
      requestRef.current.prepend(buffered);
    } else {
      const raw = await requestRef.current.refresh();
      if (!hasRaw(raw)) return;
      requestRef.current.apply(raw);
    }
    bufferedRef.current.clear();
    setPending(0);
    updateMode("live");
    scrolledRef.current = false;
    setScrolled(false);
    ctx.scroll?.to(0);
  }, [ctx, updateMode, requestRef, bufferedRef, scrolledRef, setPending, setScrolled]);
  const setMode = useCallback(
    (next: LiveMode) => {
      if (next === "live") void flush();
      else updateMode("paused");
    },
    [flush, updateMode],
  );
  const load = useCallback(
    (cursor?: string) => {
      if (cursor) updateMode("paused");
      return requestRef.current.load(cursor);
    },
    [updateMode, requestRef],
  );
  return { flush, setMode, load };
}

function useLiveSubscription(ctx: UiComponentContext, enabled: boolean, reconcile: () => Promise<void>): void {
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
}

function useScrollPause(
  ctx: UiComponentContext,
  enabled: boolean,
  core: Pick<LiveCore, "modeRef" | "scrolledRef" | "setScrolled" | "updateMode">,
): void {
  const { modeRef, scrolledRef, setScrolled, updateMode } = core;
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
  }, [ctx, enabled, modeRef, scrolledRef, setScrolled, updateMode]);
}

export function useLiveFeed(
  ctx: UiComponentContext,
  enabled: boolean,
  request: FeedRequest,
  query: string,
  filters: EventFilters,
): LiveState {
  const core = useLiveStateCore(query, filters);
  const requestRef = useRef(request);
  requestRef.current = request;
  const { flush, setMode, load } = useLiveActions(ctx, core, requestRef);
  const reconcile = useReconcile(
    enabled,
    requestRef,
    core.modeRef,
    core.scrolledRef,
    core.bufferedRef,
    core.setPending,
  );
  useLiveSubscription(ctx, enabled, reconcile);
  useScrollPause(ctx, enabled, core);
  return { mode: core.mode, pending: core.pending, scrolled: core.scrolled, setMode, flush, load };
}
