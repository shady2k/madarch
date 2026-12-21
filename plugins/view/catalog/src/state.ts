import { useEffect, useMemo, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { groupAreas, loadCatalogEntries, matchesQuery, type CatalogEntry } from "./model.ts";

export function useCatalogData(context: UiComponentContext) {
  const [entries, setEntries] = useState<readonly CatalogEntry[]>();
  useEffect(() => {
    let active = true;
    void loadCatalogEntries(context).then((rows) => {
      if (active && !context.signal.aborted) setEntries(rows);
    });
    return () => {
      active = false;
    };
  }, [context]);
  return entries;
}

function defaultSelection(entries: readonly CatalogEntry[]): string {
  return entries.find((item) => item.prefix === "glossary-term")?.listOp ?? entries[0]?.listOp ?? "";
}

function toggleSet(prev: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(prev);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function deriveCatalog(entries: readonly CatalogEntry[], query: string, areaId: string, selectedOp: string) {
  const queryMatches = entries.filter((item) => matchesQuery(item, query));
  const allAreas = groupAreas(queryMatches);
  const visible = areaId ? queryMatches.filter((i) => i.areaId === areaId) : queryMatches;
  const areaTitle = areaId ? (allAreas.find((a) => a.id === areaId)?.label ?? t("all-areas")) : t("all-areas");
  return { queryMatches, allAreas, visible, areaTitle, selected: visible.find((i) => i.listOp === selectedOp) };
}

export function useCatalogState(entries: readonly CatalogEntry[]) {
  const [query, setQuery] = useState("");
  const [areaId, setAreaId] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedOp, setSelectedOp] = useState(() => defaultSelection(entries));
  const [detailOpen, setDetailOpen] = useState(false);
  const derived = useMemo(
    () => deriveCatalog(entries, query, areaId, selectedOp),
    [entries, query, areaId, selectedOp],
  );
  const toggleArea = (id: string) => {
    setExpanded((prev) => toggleSet(prev, id));
  };
  const pickArea = (next: string) => {
    setAreaId(next);
    setMenuOpen(false);
    setSelectedOp((next ? derived.queryMatches.find((i) => i.areaId === next) : derived.queryMatches[0])?.listOp ?? "");
  };
  return {
    query,
    setQuery,
    areaId,
    menuOpen,
    setMenuOpen,
    expanded,
    selectedOp,
    setSelectedOp,
    detailOpen,
    setDetailOpen,
    ...derived,
    toggleArea,
    pickArea,
  };
}

export type CatalogState = ReturnType<typeof useCatalogState>;
