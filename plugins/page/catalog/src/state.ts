import { useEffect, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogBindings } from "./bindings.ts";
import { groupAreas, loadCatalogEntries, rankCatalogEntries, type CatalogEntry } from "./model.ts";

import { availableEntries, canManagePlugins, loadPlugins, pluginTypeLabels, updatePlugin } from "./plugins.ts";

const STORAGE_KEY = "madarch.catalog.state";

export type CatalogViewMode = "list" | "schema";

interface SavedCatalogState {
  readonly query: string;
  readonly areaId: string;
  readonly menuOpen: boolean;
  readonly viewMode: CatalogViewMode;
}

const LIVE_DEBOUNCE_MS = 200;

function extractLiveCounts(payload: unknown): ReadonlyMap<string, number> | undefined {
  const raw = record(record(payload)?.counts);
  if (!raw) return undefined;
  const counts = new Map<string, number>();
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value === "number") counts.set(name, value);
  }
  return counts;
}

function applyLiveCounts(
  entries: readonly CatalogEntry[],
  liveCounts: ReadonlyMap<string, number>,
): readonly CatalogEntry[] | undefined {
  const enabled = entries.filter((entry) => entry.enabled);
  if (!enabled.length || !enabled.every((entry) => liveCounts.has(entry.listOp))) return undefined;
  return entries.map((entry) => {
    if (!entry.enabled) return entry;
    const count = liveCounts.get(entry.listOp);
    return count === undefined || entry.count === count ? entry : { ...entry, count };
  });
}

const DIGITS = /^\d+$/;

function isOlderRevision(incoming: string, current: string | undefined): boolean {
  if (current === undefined) return false;
  if (DIGITS.test(incoming) && DIGITS.test(current)) return BigInt(incoming) < BigInt(current);
  return false;
}

function useLiveCatalogSync(
  subscribeEvent: UiComponentContext["subscribeEvent"],
  signal: AbortSignal,
  onLiveCounts: (counts: ReadonlyMap<string, number>, revision: string) => boolean,
  onInvalidate: () => void,
): number {
  const [liveTick, setLiveTick] = useState(0);
  const handlersRef = useRef({ onLiveCounts, onInvalidate });
  handlersRef.current = { onLiveCounts, onInvalidate };
  useEffect(() => {
    if (!subscribeEvent) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (signal.aborted) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (!signal.aborted) setLiveTick((n) => n + 1);
      }, LIVE_DEBOUNCE_MS);
    };
    const offCounts = subscribeEvent("graph.counts.live", "1.0.0", (payload) => {
      const data = record(payload);
      if (typeof data?.revision !== "string") return;
      const counts = extractLiveCounts(payload);
      if (counts && handlersRef.current.onLiveCounts(counts, data.revision)) return;
      schedule();
    });
    const offFill = subscribeEvent("fill.changed", "1.0.0", () => {
      handlersRef.current.onInvalidate();
      schedule();
    });
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      offFill();
      offCounts();
    };
  }, [subscribeEvent, signal]);
  return liveTick;
}

export function useCatalogData(context: UiComponentContext, config?: CatalogBindings) {
  const [data, setData] = useState<{
    operations: UiComponentContext["operations"];
    invoke: UiComponentContext["invoke"];
    entries?: readonly CatalogEntry[];
    plugins?: Awaited<ReturnType<typeof loadPlugins>>;
  }>();
  const { operations, invoke, signal, subscribeEvent } = context;
  const liveCountsRef = useRef<ReadonlyMap<string, number> | undefined>(undefined);
  const liveRevisionRef = useRef<string | undefined>(undefined);
  const liveVersionRef = useRef(0);
  const dataRef = useRef(data);
  dataRef.current = data;
  const liveTick = useLiveCatalogSync(
    subscribeEvent,
    signal,
    (counts, revision) => {
      if (isOlderRevision(revision, liveRevisionRef.current)) return true;
      liveRevisionRef.current = revision;
      liveCountsRef.current = counts;
      liveVersionRef.current += 1;
      const current = dataRef.current;
      if (!current?.entries || current.operations !== operations || current.invoke !== invoke) return false;
      const updated = applyLiveCounts(current.entries, counts);
      if (!updated) return false;
      setData({ ...current, entries: updated });
      return true;
    },
    () => {
      liveCountsRef.current = undefined;
      liveVersionRef.current += 1;
    },
  );
  const contextRef = useRef(context);
  contextRef.current = context;
  useEffect(() => {
    let active = true;
    const current = contextRef.current;
    const liveCounts = liveCountsRef.current;
    const startVersion = liveVersionRef.current;
    void loadPlugins(current)
      .then(
        async (plugins) => {
          const entries = await loadCatalogEntries(current, config, pluginTypeLabels(plugins), liveCounts);
          return { entries: [...entries, ...availableEntries(plugins, config ?? {})], plugins };
        },
        async () => ({ entries: await loadCatalogEntries(current, config, undefined, liveCounts) }),
      )
      .then(
        (result) => {
          if (!active || signal.aborted) return;
          const newer = liveVersionRef.current !== startVersion ? liveCountsRef.current : undefined;
          const entries = newer
            ? result.entries.map((entry) => {
                if (!entry.enabled) return entry;
                const count = newer.get(entry.listOp);
                return count === undefined ? entry : { ...entry, count };
              })
            : result.entries;
          setData({ operations, invoke, ...result, entries });
        },
        () => {
          if (active && !signal.aborted) setData({ operations, invoke });
        },
      );
    return () => {
      active = false;
    };
  }, [operations, invoke, signal, config, liveTick]);
  return data?.operations === operations && data.invoke === invoke ? data : undefined;
}

export function usePluginUpdate(context: UiComponentContext) {
  const inFlight = useRef(false);
  const [pending, setPending] = useState("");
  const [failed, setFailed] = useState(false);
  const change = (id: string, enabled: boolean) => {
    if (inFlight.current || !canManagePlugins(context)) return;
    inFlight.current = true;
    setPending(id);
    setFailed(false);
    void updatePlugin(context, id, enabled)
      .then(
        () => context.reload?.(),
        () => {
          if (!context.signal.aborted) setFailed(true);
        },
      )
      .finally(() => {
        inFlight.current = false;
        setPending("");
      });
  };
  return { change, pending, failed };
}

function catalogHashPath(): string | undefined {
  const [path = ""] = (location.hash || "").split("?", 1);
  return path === "#catalog" || path === "#page/catalog" ? path : undefined;
}

function readSavedStorage(): SavedCatalogState | undefined {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const parsed = raw ? record(JSON.parse(raw)) : undefined;
    if (!parsed) return undefined;
    return {
      query: typeof parsed.query === "string" ? parsed.query : "",
      areaId: typeof parsed.areaId === "string" ? parsed.areaId : "",
      menuOpen: parsed.menuOpen === true,
      viewMode: parsed.viewMode === "schema" ? "schema" : "list",
    };
  } catch {
    return undefined;
  }
}

function initialCatalogState(entries: readonly CatalogEntry[]) {
  const [, rawQuery] = (location.hash || "").split("?", 2);
  const params = new URLSearchParams(rawQuery);
  const saved = readSavedStorage();
  const knownAreas = new Set(entries.map((item) => item.areaId));
  const { query, areaId } = resolveInitialFilter(params, saved, knownAreas);
  const rawView = params.get("view");
  const viewMode: CatalogViewMode =
    rawView === "schema" ? "schema" : rawView === "list" ? "list" : (saved?.viewMode ?? "list");
  return { query, areaId, menuOpen: saved?.menuOpen ?? false, viewMode };
}

const orEmpty = (value: string | null | undefined): string => value ?? "";

function pickFilterValues(params: URLSearchParams, saved: SavedCatalogState | undefined) {
  if (params.has("q") || params.has("area")) {
    return { query: orEmpty(params.get("q")), rawArea: orEmpty(params.get("area")) };
  }
  return { query: orEmpty(saved?.query), rawArea: orEmpty(saved?.areaId) };
}

function resolveInitialFilter(
  params: URLSearchParams,
  saved: SavedCatalogState | undefined,
  knownAreas: ReadonlySet<string>,
): { readonly query: string; readonly areaId: string } {
  const { query, rawArea } = pickFilterValues(params, saved);
  return { query, areaId: knownAreas.has(rawArea) ? rawArea : "" };
}

function writeCatalogHash(query: string, areaId: string, detailOp: string, viewMode: CatalogViewMode): void {
  const path = catalogHashPath();
  if (!path) return;
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (areaId) params.set("area", areaId);
  if (viewMode === "schema") params.set("view", "schema");
  if (detailOp) params.set("type", detailOp);
  const suffix = params.toString();
  const next = suffix ? `${path}?${suffix}` : path;
  if (location.hash !== next) history.replaceState(history.state, "", next);
}

function persistCatalogState(state: SavedCatalogState, detailOp: string): void {
  const { query, areaId, menuOpen, viewMode } = state;
  try {
    const empty = !query && !areaId && !menuOpen && viewMode === "list";
    if (empty) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  writeCatalogHash(query, areaId, detailOp, viewMode);
}

function deriveCatalog(entries: readonly CatalogEntry[], query: string, areaId: string) {
  const queryMatches = rankCatalogEntries(entries, query);
  const allAreas = groupAreas(entries).map((area) => ({
    ...area,
    items: rankCatalogEntries(area.items, query),
  }));
  const visible = areaId ? queryMatches.filter((i) => i.areaId === areaId) : queryMatches;
  const areaTitle = areaId ? (allAreas.find((a) => a.id === areaId)?.label ?? t("all-areas")) : t("all-areas");
  return { queryMatches, allAreas, visible, areaTitle };
}

const statuses = ["active", "available", "all"] as const;
type Status = (typeof statuses)[number];

function useStatusFilter(query: string, admin: boolean, pickArea: (area: string) => void) {
  const [status, setStatus] = useState<Status>();
  const [showService, setShowService] = useState(false);
  return {
    selected: status ?? (query.trim() ? "all" : "active"),
    statuses,
    resetStatus: () => {
      setStatus(undefined);
    },
    pickStatus: (value: string) => {
      const next = statuses.find((candidate) => candidate === value);
      if (!next) return;
      setStatus(next);
      pickArea("");
    },
    showingService: admin && showService,
    toggleService: () => {
      setShowService((value) => !value);
      pickArea("");
    },
  };
}

function initialDetailOp(entries: readonly CatalogEntry[]): string {
  const type = new URLSearchParams(location.hash.split("?", 2)[1]).get("type");
  return entries.some((item) => item.listOp === type && item.enabled) ? (type ?? "") : "";
}

function useDetailOp(entries: readonly CatalogEntry[]) {
  const [detailOp, setDetailOp] = useState(() => initialDetailOp(entries));
  useEffect(() => {
    const sync = () => {
      const type = new URLSearchParams(location.hash.split("?", 2)[1]).get("type") ?? "";
      if (!type) setDetailOp("");
      else if (entries.some((item) => item.listOp === type && item.enabled)) setDetailOp(type);
    };
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, [entries]);
  return [detailOp, setDetailOp] as const;
}

export function useCatalogState(entries: readonly CatalogEntry[], serviceIds: ReadonlySet<string>, admin: boolean) {
  const [initial] = useState(() => initialCatalogState(entries));
  const [query, setQuery] = useState(initial.query);
  const [areaId, setAreaId] = useState(initial.areaId);
  const [menuOpen, setMenuOpen] = useState(initial.menuOpen);
  const [viewMode, setViewMode] = useState<CatalogViewMode>(initial.viewMode);
  const [detailOp, setDetailOp] = useDetailOp(entries);
  const filters = useStatusFilter(query, admin, setAreaId);
  const filtered = entries.filter((entry) => {
    if (serviceIds.has(entry.pluginId) !== filters.showingService) return false;
    return filters.selected === "all" || entry.enabled === (filters.selected === "active");
  });
  useEffect(() => {
    persistCatalogState({ query, areaId, menuOpen, viewMode }, detailOp);
  }, [query, areaId, menuOpen, viewMode, detailOp]);
  const derived = deriveCatalog(filtered, query, areaId);
  const detailEntry = entries.find((entry) => entry.listOp === detailOp && (entry.enabled || filtered.includes(entry)));
  const pickArea = (next: string) => {
    setAreaId(next);
    setMenuOpen(false);
  };
  return {
    query,
    setQuery: (value: string) => {
      setQuery(value);
      filters.resetStatus();
    },
    ...filters,
    areaId,
    menuOpen,
    setMenuOpen,
    viewMode,
    setViewMode,
    setDetailOp,
    ...derived,
    detailEntry,
    pickArea,
  };
}

export type CatalogState = ReturnType<typeof useCatalogState>;
