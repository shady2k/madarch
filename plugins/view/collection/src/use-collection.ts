import { enumLabel } from "@madarch/contract-i18n";
import { ownerFieldLabel, t } from "./messages.ts";
import { useEffect, useMemo, useState } from "react";
import { record, route, text, type UiComponentContext } from "@madarch/contract-ui";
import { isAborted, updateParams, urlParams } from "./projection-state.ts";
import { readCollectionPage, relationInput } from "./projection.ts";

type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;

export interface ResolvedCollection {
  readonly operation: string;
  readonly prefix: string;
  readonly owner?: string;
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

function hasOp(context: UiComponentContext, name: string): boolean {
  return context.operations.some((op) => op.name === name);
}

const requestedOp = (context: UiComponentContext) =>
  typeof context.props?.operation === "string" ? context.props.operation : (context.route?.[1] ?? route()[1]);

export function resolveCollection(context: UiComponentContext): ResolvedCollection | undefined {
  const opName = requestedOp(context);
  const descriptor = context.operations.find((candidate) => candidate.name === opName);
  if (!descriptor?.collection) return undefined;
  const prefix = descriptor.name.replace(/\.list$/, "");
  const schemaOp = descriptor.collection.schemaOperation ?? `${prefix}.schema`;
  const canCreate = hasOp(context, `${prefix}.create`) && hasOp(context, schemaOp);
  return {
    operation: descriptor.name,
    prefix,
    owner: descriptor.owner,
    metadata: descriptor.collection,
    canCreate,
  };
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

function buildFacets(
  rows: readonly Record<string, unknown>[],
  target: ResolvedCollection,
  columns: readonly { readonly name: string }[],
) {
  const owner = target.owner ?? target.prefix;
  return columns.flatMap(({ name: id }) => {
    const vals = [...new Set(rows.map((r) => (typeof r[id] === "string" ? r[id].trim() : "")).filter(Boolean))];
    if (!vals.length) return [];
    const options = vals.slice(0, 8).map((v) => ({ value: v, label: enumLabel(owner, target.metadata.locales, v) }));
    return [{ id, label: ownerFieldLabel(owner, target.metadata.locales, id), options }];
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

const initFilter = (tabState?: UiComponentContext["tabState"]): FilterState =>
  tabState && (tabState.search !== undefined || tabState.filters !== undefined)
    ? { query: tabState.search ?? "", facets: tabState.filters ?? {} }
    : readFilter();

export function useFilterController(
  rows: readonly Record<string, unknown>[] | null,
  target: ResolvedCollection,
  columns: readonly { readonly name: string }[] = [],
  context?: UiComponentContext,
) {
  const [filter, setFilter] = useState<FilterState>(() => initFilter(context?.tabState));
  const facets = useMemo(() => (rows ? buildFacets(rows, target, columns) : []), [rows, target, columns]);
  const matches = useMemo(() => (rows ? filterRows(rows, filter) : []), [rows, filter]);
  const onFilterChange = (next: FilterState) => {
    setFilter(next);
    writeFilter(next);
    context?.setTabState?.({ search: next.query, filters: next.facets });
  };
  return { filter, facets, matches, onFilterChange };
}

const optArr = (v: unknown) => (Array.isArray(v) ? v : undefined);
const optProp = (key: string, value: unknown) => (value ? { [key]: value } : {});
const tableConfigProps = (context?: UiComponentContext) => {
  const t = record(context?.props?.table);
  return {
    ...optProp("badgeColumns", optArr(t?.badgeColumns)),
    ...optProp("mobileColumns", optArr(t?.mobileColumns)),
    ...optProp("statusVariants", record(context?.props?.statusVariants)),
  };
};
export function buildTableProps(
  target: ResolvedCollection,
  matches: readonly Record<string, unknown>[],
  context?: UiComponentContext,
) {
  const owner = target.owner ?? target.prefix;
  const columnLabels = Object.fromEntries(
    target.metadata.columns.map((col) => [col, ownerFieldLabel(owner, target.metadata.locales, col)]),
  );
  const titleField = target.metadata.titleField ?? target.metadata.detail?.titleField;
  return {
    columns: target.metadata.columns,
    columnLabels,
    rows: matches,
    stickyHeader: true,
    operation: target.operation,
    ...optProp("titleField", titleField),
    ...optProp("idField", target.metadata.detail?.idField),
    ...tableConfigProps(context),
  };
}
