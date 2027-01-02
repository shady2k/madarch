import { isJsonValue, nonEmptyString } from "@madarch/contract-object";
import { jsonObject, record, type JsonObject, type UiComponentContext } from "@madarch/contract-ui";
import type { Bindings } from "./messages.ts";

export type Data = JsonObject;
export type Statement = {
  id: string;
  text: string;
  entity: Data;
  outgoing: readonly JsonObject[];
  incoming?: readonly JsonObject[];
};
export type Source =
  | { restricted: true }
  | { restricted: false; target: string; statementId: string; evidence: Data | undefined; note: string | undefined };
export const str = nonEmptyString;

function checkedRow(raw: object | undefined): JsonObject | undefined {
  return isJsonValue(raw) ? jsonObject(raw) : undefined;
}

function rows(recordValue: object | undefined, key: "outgoing" | "incoming"): readonly JsonObject[] {
  const value = record(recordValue)?.[key];
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = checkedRow(record(item));
    return row ? [row] : [];
  });
}

const textOf = (entity: Data | undefined, field?: string) =>
  field && typeof entity?.[field] === "string" ? entity[field] : undefined;
function parse(row: object | undefined, fields?: Bindings["fields"]): Statement[] {
  const data = record(row);
  const entity = checkedRow(record(data?.entity));
  const text = textOf(entity, fields?.text);
  if (!entity || typeof entity.id !== "string" || text === undefined) return [];
  return [{ id: entity.id, text, entity, outgoing: rows(data, "outgoing"), incoming: rows(data, "incoming") }];
}

export async function query(ctx: UiComponentContext, op: string | undefined, input: Data, fields?: Bindings["fields"]) {
  if (!op || !ctx.operations.some((entry) => entry.name === op)) return null;
  const response = record(await ctx.invoke(op, input, ctx.signal).catch(() => undefined));
  return Array.isArray(response?.items) ? response.items.flatMap((item) => parse(record(item), fields)) : null;
}

export function sources(row: Statement, relation?: Bindings["relation"]): Source[] {
  if (!relation) return [];
  const inverse = relation.direction === "inverse";
  const edges = inverse ? (row.incoming ?? []) : row.outgoing;
  const targetKey = inverse ? "fromId" : "toId";
  return edges.flatMap((edge): Source[] => {
    if (edge.redacted === true) return [{ restricted: true }];
    const target = edge[targetKey];
    if (edge.relationType !== relation.id || typeof target !== "string") return [];
    return [
      { restricted: false, target, statementId: row.id, evidence: jsonObject(edge.evidence), note: str(edge.note) },
    ];
  });
}

export async function readSource(ctx: UiComponentContext, id: string) {
  const type = id.slice(0, id.lastIndexOf("-"));
  const operation = ctx.operations.find(
    (entry) => entry.entityType === type || entry.collection?.detail?.operation === `${type}.get`,
  );
  const detail = operation?.collection?.detail;
  if (!operation || !detail) return null;
  const title = operation.entityType
    ? await graphSourceTitle(ctx, id, operation.entityType)
    : ctx.operations.some((entry) => entry.name === detail.operation)
      ? await sourceTitle(ctx, id, detail)
      : null;
  return title ? { operation: operation.name, title } : null;
}

async function graphSourceTitle(ctx: UiComponentContext, id: string, type: string) {
  const shown = record(await ctx.invoke("graph.show", { id }, ctx.signal).catch(() => null));
  return shown?.status === "found" && shown.id === id && shown.type === type ? (str(shown.title) ?? id) : null;
}

type Detail = NonNullable<NonNullable<UiComponentContext["operations"][number]["collection"]>["detail"]>;
async function sourceTitle(ctx: UiComponentContext, id: string, detail: Detail) {
  const result = record(await ctx.invoke(detail.operation, { [detail.inputField]: id }, ctx.signal).catch(() => null));
  const entity = detail.entityField ? record(result?.[detail.entityField]) : result;
  return entity ? (str(entity[detail.titleField ?? "title"]) ?? id) : null;
}

export async function loadStatement(ctx: UiComponentContext, id: string, bindings?: Bindings) {
  const op = bindings?.operations?.get;
  if (!op || !ctx.operations.some((entry) => entry.name === op)) return null;
  return parse(record(await ctx.invoke(op, { id }, ctx.signal).catch(() => null)), bindings.fields)[0] ?? null;
}
