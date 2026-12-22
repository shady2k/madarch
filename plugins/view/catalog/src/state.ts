import { useEffect, useMemo, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogBindings } from "./bindings.ts";
import { groupAreas, loadCatalogEntries, matchesQuery, type CatalogEntry } from "./model.ts";

const STORAGE_KEY = "madarch.catalog.state";

interface SavedCatalogState {
  readonly query: string;
  readonly areaId: string;
  readonly expanded: readonly string[];
  readonly menuOpen: boolean;
}

export function useCatalogData(context: UiComponentContext, config?: CatalogBindings) {
  const [entries, setEntries] = useState<readonly CatalogEntry[]>();
  useEffect(() => {
    let active = true;
    void loadCatalogEntries(context, config).then((rows) => {
      if (active && !context.signal.aborted) setEntries(rows);
    });
    return () => {
      active = false;
    };
  }, [context, config]);
  return entries;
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
    const expanded = Array.isArray(parsed.expanded)
      ? parsed.expanded.filter((id): id is string => typeof id === "string")
      : [];
    return {
      query: typeof parsed.query === "string" ? parsed.query : "",
      areaId: typeof parsed.areaId === "string" ? parsed.areaId : "",
      expanded,
      menuOpen: parsed.menuOpen === true,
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
  const expanded = new Set((saved?.expanded ?? []).filter((id) => knownAreas.has(id)));
  if (areaId) expanded.add(areaId);
  return { query, areaId, expanded, menuOpen: saved?.menuOpen ?? false };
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

function writeCatalogHash(query: string, areaId: string): void {
  const path = catalogHashPath();
  if (!path) return;
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (areaId) params.set("area", areaId);
  const suffix = params.toString();
  const next = suffix ? `${path}?${suffix}` : path;
  if (location.hash !== next) history.replaceState(history.state, "", next);
}

function persistCatalogState(state: SavedCatalogState): void {
  const { query, areaId, expanded, menuOpen } = state;
  try {
    const empty = !query && !areaId && !expanded.length && !menuOpen;
    if (empty) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  writeCatalogHash(query, areaId);
}

function deriveCatalog(entries: readonly CatalogEntry[], query: string, areaId: string, detailOp: string) {
  const queryMatches = entries.filter((item) => matchesQuery(item, query));
  const allAreas = groupAreas(entries).map((area) => ({
    ...area,
    items: query ? area.items.filter((item) => matchesQuery(item, query)) : area.items,
  }));
  const visible = areaId ? queryMatches.filter((i) => i.areaId === areaId) : queryMatches;
  const areaTitle = areaId ? (allAreas.find((a) => a.id === areaId)?.label ?? t("all-areas")) : t("all-areas");
  const detailEntry = entries.find((i) => i.listOp === detailOp);
  return { queryMatches, allAreas, visible, areaTitle, detailEntry };
}

export function useCatalogState(entries: readonly CatalogEntry[]) {
  const [initial] = useState(() => initialCatalogState(entries));
  const [query, setQuery] = useState(initial.query);
  const [areaId, setAreaId] = useState(initial.areaId);
  const [menuOpen, setMenuOpen] = useState(initial.menuOpen);
  const [detailOp, setDetailOp] = useState("");
  useEffect(() => {
    persistCatalogState({ query, areaId, expanded: [...initial.expanded], menuOpen });
  }, [query, areaId, initial.expanded, menuOpen]);
  const derived = useMemo(() => deriveCatalog(entries, query, areaId, detailOp), [entries, query, areaId, detailOp]);
  const pickArea = (next: string) => {
    setAreaId(next);
    setMenuOpen(false);
  };
  return {
    query,
    setQuery,
    areaId,
    menuOpen,
    setMenuOpen,
    setDetailOp,
    ...derived,
    pickArea,
  };
}

export type CatalogState = ReturnType<typeof useCatalogState>;
