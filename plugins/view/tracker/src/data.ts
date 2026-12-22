import { useEffect, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type Row = Record<string, unknown>;
export interface LoadedDetail {
  readonly entity: Row;
  readonly incoming: readonly Row[];
  readonly outgoing: readonly Row[];
  readonly response: Row;
}
type TrackerProps = Readonly<Record<string, unknown>>;
export type MoveStageConfig = Readonly<
  Record<"moveOperation" | "stageOperation" | "milestoneKind" | "parentRelation" | "orderField", string> & {
    titleFields: readonly string[];
  }
>;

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

const propStr = (p: TrackerProps | undefined, k: string): string =>
  typeof p?.[k] === "string" && p[k].trim() ? p[k].trim() : "";
export const propString = propStr;
export const propStringList = (p: TrackerProps | undefined, k: string): readonly string[] =>
  Array.isArray(p?.[k]) ? p[k].filter((i): i is string => typeof i === "string" && i.trim().length > 0) : [];
export const fieldValue = (row: Row | null | undefined, key: string | undefined): unknown =>
  row && key ? row[key] : undefined;
export const rowLabel = (row: Row, fields: readonly string[]): string => {
  const found = fields
    .map((f) => fieldValue(row, f))
    .find((v): v is string => typeof v === "string" && v.trim().length > 0);
  return found ?? (typeof row.id === "string" ? row.id : "");
};
export const findListDescriptor = (ctx: UiComponentContext, kind: string) =>
  kind ? ctx.operations.find((op) => op.entityKind === kind && op.collection) : undefined;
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

const asRowList = (v: unknown): Row[] =>
  Array.isArray(v) ? v.map((i) => record(i)).filter((i): i is Row => i !== undefined) : [];

function toDetail(
  res: Row,
  d: { readonly entityField?: string; readonly incomingField?: string; readonly outgoingField?: string },
): LoadedDetail | null {
  const entity = d.entityField ? record(res[d.entityField]) : res;
  return entity
    ? {
        entity,
        incoming: asRowList(res[d.incomingField ?? "incoming"]),
        outgoing: asRowList(res[d.outgoingField ?? "outgoing"]),
        response: res,
      }
    : null;
}

export async function readRecordDetail(
  ctx: UiComponentContext,
  kind: string,
  id: string,
  signal: AbortSignal,
): Promise<LoadedDetail | null> {
  const detail = findListDescriptor(ctx, kind)?.collection?.detail;
  if (!detail || !hasOperation(ctx, detail.operation)) return null;
  const response = record(await ctx.invoke(detail.operation, { [detail.inputField]: id }, signal));
  return response ? toDetail(response, detail) : null;
}

const stageOrder = (row: Row, k: string): number =>
  typeof fieldValue(row, k) === "number" ? (fieldValue(row, k) as number) : Number.MAX_SAFE_INTEGER;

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

export async function loadTaskStages(
  ctx: UiComponentContext,
  kind: string,
  id: string,
  c: MoveStageConfig,
  signal: AbortSignal,
): Promise<readonly Row[] | undefined> {
  const detail = await readRecordDetail(ctx, kind, id, signal);
  if (!detail || !c.milestoneKind || !c.parentRelation) return undefined;
  const targets = [
    ...new Set(
      detail.outgoing
        .filter((e) => e.relationType === c.parentRelation && typeof e.toId === "string" && e.active !== false)
        .map((e) => e.toId as string),
    ),
  ];
  if (!targets.length) return undefined;
  const hits = await Promise.all(
    targets.map(async (tid) =>
      (await readRecordDetail(ctx, c.milestoneKind, tid, signal).catch(() => null)) ? tid : undefined,
    ),
  );
  const matches = hits.filter((tid): tid is string => tid !== undefined);
  return matches.length === 1
    ? readStagesForMilestone(
        ctx,
        c.stageOperation,
        c.parentRelation,
        matches[0] ?? "",
        c.orderField,
        c.titleFields,
        signal,
      )
    : undefined;
}
