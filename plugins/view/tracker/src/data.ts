import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type Row = Record<string, unknown>;

interface LoadedDetail {
  readonly entity: Row;
  readonly incoming: readonly Row[];
  readonly outgoing: readonly Row[];
}

export function propString(
  props: Readonly<Record<string, unknown>> | undefined,
  key: string,
  fallback: string,
): string {
  const value = props?.[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}

export function findListDescriptor(context: UiComponentContext, entityKind: string) {
  return context.operations.find((op) => op.entityKind === entityKind && op.collection);
}

export function hasOperation(context: UiComponentContext, name: string): boolean {
  return context.operations.some((op) => op.name === name);
}

async function listPage(
  context: UiComponentContext,
  operation: string,
  filter: Readonly<Record<string, unknown>>,
  offset: number,
  signal: AbortSignal,
) {
  const result = record(await context.invoke(operation, { ...filter, offset, limit: 500 }, signal));
  if (!Array.isArray(result?.items) || typeof result.total !== "number") throw new Error(t("tasks-unavailable"));
  return { items: result.items as unknown[], total: result.total };
}

export async function readPagedRows(
  context: UiComponentContext,
  operation: string,
  filter: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
  entityType?: string,
): Promise<Row[]> {
  const rows: Row[] = [];
  let offset = 0;
  for (;;) {
    const { items, total } = await listPage(context, operation, filter, offset, signal);
    for (const item of items) {
      const row = record(item);
      if (row && (!entityType || row.entityType === entityType)) rows.push(row);
    }
    offset += items.length;
    if (offset >= total) return rows;
    if (!items.length) throw new Error(t("tasks-unavailable"));
  }
}

function asRowList(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => record(item)).filter((item): item is Row => item !== undefined);
}

function extractDetail(
  response: Row,
  detail: { readonly entityField?: string; readonly incomingField?: string; readonly outgoingField?: string },
): LoadedDetail | null {
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  if (!entity) return null;
  return {
    entity,
    incoming: asRowList(response[detail.incomingField ?? "incoming"]),
    outgoing: asRowList(response[detail.outgoingField ?? "outgoing"]),
  };
}

export async function readRecordDetail(
  context: UiComponentContext,
  entityKind: string,
  id: string,
  signal: AbortSignal,
): Promise<LoadedDetail | null> {
  const detail = findListDescriptor(context, entityKind)?.collection?.detail;
  if (!detail || !hasOperation(context, detail.operation)) return null;
  const response = record(await context.invoke(detail.operation, { [detail.inputField]: id }, signal));
  return response ? extractDetail(response, detail) : null;
}

function stageOrder(row: Row): number {
  return typeof row.order === "number" ? row.order : Number.MAX_SAFE_INTEGER;
}

function stageSortKey(row: Row): string {
  if (typeof row.title === "string") return row.title;
  return typeof row.id === "string" ? row.id : "";
}

function sortStages(rows: readonly Row[]): Row[] {
  return [...rows].sort((a, b) => {
    const diff = stageOrder(a) - stageOrder(b);
    return diff !== 0 ? diff : stageSortKey(a).localeCompare(stageSortKey(b));
  });
}

export async function readStagesForMilestone(
  context: UiComponentContext,
  stageOperation: string,
  milestoneId: string,
  signal: AbortSignal,
): Promise<Row[]> {
  if (!hasOperation(context, stageOperation)) return [];
  const rows = await readPagedRows(context, stageOperation, { partOf: milestoneId }, signal);
  return sortStages(rows);
}
