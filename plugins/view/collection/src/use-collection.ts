import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useEffect, useState } from "react";
import { record, route, text, type UiComponentContext } from "@madarch/contract-ui";

import { updateParams, urlParams } from "./projection-state.ts";
import { relationInput } from "./projection.ts";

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

export function readFilter(): FilterState {
  const params = urlParams();
  const facets = Object.fromEntries(
    [...params].filter(([key]) => key.startsWith("facet.")).map(([key, value]) => [key.slice(6), value]),
  );
  return { query: params.get("q") ?? "", facets };
}

export function writeFilter(state: FilterState): void {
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

function toRows(value: unknown): Record<string, unknown>[] {
  const items: unknown = record(value)?.items ?? value;
  if (!Array.isArray(items)) throw new Error(t("invalid-collection"));
  return items.map((item: unknown) => record(item) ?? { value: item });
}

export async function readRows(
  context: Pick<UiComponentContext, "invoke" | "signal">,
  operation: string,
  input: Record<string, unknown>,
  all: boolean,
) {
  const rows: Record<string, unknown>[] = [];
  let offset = 0;
  do {
    const result = await context.invoke(operation, all ? { ...input, limit: 500, offset } : input, context.signal);
    const items = toRows(result);
    rows.push(...items);
    offset += items.length;
    const total = record(result)?.total;
    if (!all || !items.length || typeof total !== "number" || offset >= total) return rows;
  } while (offset <= 100000);
  return rows;
}

export function useCollectionRows(
  context: UiComponentContext,
  operation: string | undefined,
  reloadTick: number,
  relationKey: string | undefined,
  related: string,
  all: boolean,
) {
  const [rows, setRows] = useState<readonly Record<string, unknown>[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!operation) return;
    let active = true;
    void readRows(context, operation, relationInput(relationKey, related), all)
      .then((res) => {
        if (active) {
          setError(null);
          setRows(res);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : t("collection-load-failed"));
      });
    return () => {
      active = false;
    };
  }, [context, operation, reloadTick, relationKey, related, all]);
  return { rows, error };
}

export function buildFacets(rows: readonly Record<string, unknown>[], target: ResolvedCollection) {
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

export function filterRows(rows: readonly Record<string, unknown>[], state: FilterState) {
  const needle = state.query.trim().toLowerCase();
  const activeFacets = Object.entries(state.facets).filter(([, v]) => Boolean(v));
  return rows.filter((row) => {
    if (needle && !text(row).toLowerCase().includes(needle)) return false;
    return activeFacets.every(([k, v]) => typeof row[k] === "string" && row[k].trim() === v);
  });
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
