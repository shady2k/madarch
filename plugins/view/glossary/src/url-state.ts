import { useEffect, useState } from "react";
import type { GlossarySchema } from "./model.ts";
import type { GlossaryViewMode } from "./toolbar.tsx";

const urlParams = () => new URLSearchParams(location.hash.split("?")[1]);
function updateParams(params: URLSearchParams, pageId?: string) {
  const path = location.hash.split("?")[0] || (pageId ? `#${pageId}` : "");
  const search = params.toString();
  history.replaceState(history.state, "", search ? `${path}?${search}` : path);
}
const parseFacet = (params: URLSearchParams, key?: string, allowed?: ReadonlySet<string>) => {
  const raw = key ? params.get(key)?.trim() : "";
  return raw && (!allowed?.size || allowed.has(raw)) ? raw : "";
};
const applyPatch = (updates: Readonly<Record<string, string>>, pageId?: string) => {
  const next = urlParams();
  for (const [k, v] of Object.entries(updates))
    if (v) next.set(k, v);
    else next.delete(k);
  updateParams(next, pageId);
  return next;
};
export function useGlossaryUrlState(pageId?: string, schema?: GlossarySchema | null) {
  const [params, setParams] = useState(urlParams);
  const facetKey = schema?.facetField ? `facet.${schema.facetField}` : undefined;
  const facetFilter = parseFacet(
    params,
    facetKey,
    schema?.facetValues.length ? new Set(schema.facetValues) : undefined,
  );
  const [filtersOpen, setFiltersOpen] = useState(() => Boolean(facetFilter));
  useEffect(() => {
    if (facetFilter) setFiltersOpen(true);
  }, [facetFilter]);
  useEffect(() => {
    const sync = () => {
      setParams(urlParams());
    };
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  const rawView = params.get("view");
  const patch = (updates: Readonly<Record<string, string>>) => {
    setParams(applyPatch(updates, pageId));
  };
  return {
    view: (rawView === "board" ? "board" : "list") as GlossaryViewMode,
    explicitView: rawView === "list" || rawView === "board",
    query: params.get("q") ?? "",
    facetKey,
    facetFilter,
    filtersOpen,
    setFiltersOpen,
    patch,
  };
}
