import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useEffect, useState } from "react";
import { record, route, text, type UiComponentContext, type UiComponentNode } from "@madarch/contract-ui";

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

export function useCollectionRows(context: UiComponentContext, operation: string | undefined, reloadTick: number) {
  const [rows, setRows] = useState<readonly Record<string, unknown>[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!operation) return;
    let active = true;
    void context
      .invoke(operation, {}, context.signal)
      .then((res) => {
        if (active) {
          setError(null);
          setRows(toRows(res));
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : t("collection-load-failed"));
      });
    return () => {
      active = false;
    };
  }, [context, operation, reloadTick]);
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

export function buildTableNode(
  target: ResolvedCollection,
  matches: readonly Record<string, unknown>[],
): UiComponentNode {
  return {
    componentId: "ui.table",
    instanceId: `collection-table-${target.operation}`,
    props: {
      columns: target.metadata.columns,
      rows: matches,
      operation: target.operation,
      ...(target.metadata.detail?.idField ? { idField: target.metadata.detail.idField } : {}),
    },
  };
}
