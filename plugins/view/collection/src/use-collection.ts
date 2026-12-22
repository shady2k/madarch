import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useEffect, useMemo, useState } from "react";
import { route, text, type UiComponentContext } from "@madarch/contract-ui";

import { updateParams, urlParams } from "./projection-state.ts";
import { readCollectionPage, relationInput } from "./projection.ts";

type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;

export interface ResolvedCollection {
  readonly operation: string;
  readonly prefix: string;
  readonly metadata: CollectionPresentation;
  readonly canCreate: boolean;
}

export interface FilterState {
  readonly query: string;
  readonly facets: Readonly<Record<string, string>>;
}

function readFilter(): FilterState {
  const params = urlParams();
  const facets = Object.fromEntries(
    [...params].filter(([key]) => key.startsWith("facet.")).map(([key, value]) => [key.slice(6), value]),
  );
  return { query: params.get("q") ?? "", facets };
}

function writeFilter(state: FilterState): void {
  const params = urlParams();
  params.delete("q");
  for (const key of [...params.keys()]) if (key.startsWith("facet.")) params.delete(key);
  if (state.query) params.set("q", state.query);
  for (const [key, value] of Object.entries(state.facets)) {
    if (value) params.set(`facet.${key}`, value);
  }
  updateParams(params);
}

const facetFields = () =>
  [
    { id: "status", label: t("status") },
    { id: "priority", label: t("priority") },
  ] as const;

function hasOp(context: UiComponentContext, name: string): boolean {
  return context.operations.some((op) => op.name === name);
}

export function resolveCollection(context: UiComponentContext): ResolvedCollection | undefined {
  const opName =
    typeof context.props?.operation === "string" ? context.props.operation : (context.route?.[1] ?? route()[1]);
  const descriptor = context.operations.find((candidate) => candidate.name === opName);
  if (!descriptor?.collection) return undefined;
  const prefix = descriptor.name.replace(/\.list$/, "");
  const canCreate = hasOp(context, `${prefix}.create`) && hasOp(context, `${prefix}.schema`);
  return { operation: descriptor.name, prefix, metadata: descriptor.collection, canCreate };
}

function isAborted(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return typeof err === "object" && err !== null && "name" in err && err.name === "AbortError";
}

function loadErrorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : t("collection-load-failed");
}

export function useCollectionRows(
  context: UiComponentContext,
  operation: string | undefined,
  reloadTick: number,
  relationKey: string | undefined,
  related: string,
  all: boolean,
  onTotal?: (total: number) => void,
) {
  const [page, setPage] = useState<{ rows: readonly Record<string, unknown>[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!operation || context.signal.aborted) return;
    let active = true;
    void readCollectionPage(context, operation, relationInput(relationKey, related), all)
      .then((res) => {
        if (active && !context.signal.aborted) {
          setError(null);
          setPage(res);
          onTotal?.(res.total);
        }
      })
      .catch((err: unknown) => {
        if (active && !isAborted(err, context.signal)) setError(loadErrorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [context, operation, reloadTick, relationKey, related, all, onTotal]);
  return { rows: page?.rows ?? null, total: page?.total ?? null, error };
}

function buildFacets(rows: readonly Record<string, unknown>[], target: ResolvedCollection) {
  return facetFields().flatMap(({ id, label }) => {
    const vals = [...new Set(rows.map((r) => (typeof r[id] === "string" ? r[id].trim() : "")).filter(Boolean))];
    return vals.length
      ? [
          {
            id,
            label,
            options: vals
              .slice(0, 8)
              .map((value) => ({ value, label: enumLabel(target.prefix, target.metadata.locales, value) })),
          },
        ]
      : [];
  });
}

function filterRows(rows: readonly Record<string, unknown>[], state: FilterState) {
  const needle = state.query.trim().toLowerCase();
  const activeFacets = Object.entries(state.facets).filter(([, v]) => Boolean(v));
  return rows.filter((row) => {
    if (needle && !text(row).toLowerCase().includes(needle)) return false;
    return activeFacets.every(([k, v]) => typeof row[k] === "string" && row[k].trim() === v);
  });
}

export function useFilterController(rows: readonly Record<string, unknown>[] | null, target: ResolvedCollection) {
  const [filter, setFilter] = useState<FilterState>(readFilter);
  const facets = useMemo(() => (rows ? buildFacets(rows, target) : []), [rows, target]);
  const matches = useMemo(() => (rows ? filterRows(rows, filter) : []), [rows, filter]);
  const onFilterChange = (next: FilterState) => {
    setFilter(next);
    writeFilter(next);
  };
  return { filter, facets, matches, onFilterChange };
}

export function buildTableProps(target: ResolvedCollection, matches: readonly Record<string, unknown>[]) {
  return {
    columns: target.metadata.columns,
    rows: matches,
    stickyHeader: true,
    operation: target.operation,
    ...(target.metadata.detail?.idField ? { idField: target.metadata.detail.idField } : {}),
  };
}
