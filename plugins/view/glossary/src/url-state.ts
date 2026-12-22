import { useEffect, useState } from "react";
import type { GlossaryViewMode } from "./toolbar.tsx";

const VALID_STATUSES = new Set(["active", "deprecated"]);
const urlParams = (): URLSearchParams => new URLSearchParams(location.hash.split("?")[1]);

function updateParams(params: URLSearchParams): void {
  const [rawPath = ""] = location.hash.split("?");
  const path = rawPath || "#glossary";
  const search = params.toString();
  history.replaceState(history.state, "", search ? `${path}?${search}` : path);
}

const parseStatus = (params: URLSearchParams): string => {
  const raw = params.get("facet.status");
  return raw && VALID_STATUSES.has(raw) ? raw : "";
};

export function useGlossaryUrlState() {
  const [params, setParams] = useState(urlParams);
  const [filtersOpen, setFiltersOpen] = useState(() => Boolean(parseStatus(urlParams())));
  useEffect(() => {
    const sync = () => {
      const next = urlParams();
      setParams(next);
      if (parseStatus(next)) setFiltersOpen(true);
    };
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  const rawView = params.get("view");
  const patch = (updates: Readonly<Record<string, string>>) => {
    const next = urlParams();
    for (const [key, value] of Object.entries(updates)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    updateParams(next);
    setParams(next);
  };
  return {
    view: (rawView === "board" ? "board" : "list") as GlossaryViewMode,
    explicitView: rawView === "list" || rawView === "board",
    query: params.get("q") ?? "",
    statusFilter: parseStatus(params),
    filtersOpen,
    setFiltersOpen,
    patch,
  };
}
