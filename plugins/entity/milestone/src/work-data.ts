import { useEffect, useState } from "react";
import { record, type RowFieldMeta, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type Row = Record<string, unknown>;

export function useAsyncState<T>(
  parent: AbortSignal,
  dep: string,
  initial: T,
  load: (signal: AbortSignal) => Promise<T>,
  fallback: () => T,
): T {
  const [state, setState] = useState<T>(initial);
  useEffect(() => {
    const ctrl = new AbortController();
    const onAbort = () => {
      ctrl.abort();
    };
    parent.addEventListener("abort", onAbort, { once: true });
    void load(ctrl.signal).then(
      (next) => {
        if (!ctrl.signal.aborted) setState(next);
      },
      () => {
        if (!ctrl.signal.aborted) setState(fallback());
      },
    );
    return () => {
      ctrl.abort();
      parent.removeEventListener("abort", onAbort);
    };
  }, [parent, dep]);
  return state;
}

export const propString = (p: Readonly<Record<string, unknown>> | undefined, k: string): string =>
  typeof p?.[k] === "string" && p[k].trim() ? p[k].trim() : "";

export const propStringList = (p: Readonly<Record<string, unknown>> | undefined, k: string): readonly string[] =>
  Array.isArray(p?.[k]) ? p[k].filter((i): i is string => typeof i === "string" && i.trim().length > 0) : [];

export const rowLabel = (row: Row, fields: readonly string[]): string => {
  const found = fields.map((f) => row[f]).find((v): v is string => typeof v === "string" && v.trim().length > 0);
  return found ?? (typeof row.id === "string" ? row.id : "");
};

export const hasOperation = (ctx: UiComponentContext, name: string): boolean =>
  Boolean(name) && ctx.operations.some((op) => op.name === name);

const matchRows = (items: readonly unknown[], entityType?: string): Row[] =>
  items.map((i) => record(i)).filter((r): r is Row => Boolean(r && (!entityType || r.entityType === entityType)));

export async function readPagedRows(
  ctx: UiComponentContext,
  op: string,
  filter: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
  entityType?: string,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; ; ) {
    const res = record(await ctx.invoke(op, { ...filter, offset, limit: 500 }, signal));
    if (!Array.isArray(res?.items) || typeof res.total !== "number") throw new Error(t("tasks-unavailable"));
    rows.push(...matchRows(res.items as unknown[], entityType));
    offset += res.items.length;
    if (offset >= res.total) return rows;
    if (!res.items.length) throw new Error(t("tasks-unavailable"));
  }
}

export async function readDetailEntity(
  ctx: UiComponentContext,
  kind: string,
  id: string,
  signal: AbortSignal,
): Promise<Row | null> {
  const detail = ctx.operations.find((op) => op.entityKind === kind && op.collection)?.collection?.detail;
  if (!detail || !hasOperation(ctx, detail.operation)) return null;
  const res = record(await ctx.invoke(detail.operation, { [detail.inputField]: id }, signal));
  return res ? (detail.entityField ? (record(res[detail.entityField]) ?? null) : res) : null;
}

const stageOrder = (row: Row, k: string): number => (typeof row[k] === "number" ? row[k] : Number.MAX_SAFE_INTEGER);

export async function readStagesForMilestone(
  ctx: UiComponentContext,
  stageOp: string,
  parentRel: string,
  milestoneId: string,
  orderField: string,
  titleFields: readonly string[],
  signal: AbortSignal,
): Promise<Row[]> {
  if (!hasOperation(ctx, stageOp) || !parentRel || !milestoneId) return [];
  const rows = await readPagedRows(ctx, stageOp, { [parentRel]: milestoneId }, signal);
  return [...rows].sort(
    (a, b) =>
      stageOrder(a, orderField) - stageOrder(b, orderField) ||
      rowLabel(a, titleFields).localeCompare(rowLabel(b, titleFields)),
  );
}

export function buildRowFields(ctx: UiComponentContext, taskOp: string): readonly RowFieldMeta[] {
  const cols = ctx.operations.find((o) => o.name === taskOp)?.collection?.columns ?? ["title", "status"];
  return cols.map((key) => ({ key, label: key, format: "text", sortable: true }));
}
