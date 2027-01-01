import { record, type UiComponentContext } from "@madarch/contract-ui";
import type { Bindings } from "./messages.ts";

export type Data = Readonly<Record<string, unknown>>;
export type Statement = {
  id: string;
  text: string;
  entity: Data;
  outgoing: readonly unknown[];
  incoming?: readonly unknown[];
};
export type Source =
  | { restricted: true }
  | { restricted: false; target: string; statementId: string; evidence: Data | undefined; note: string | undefined };
export const str = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const textOf = (entity: Data | undefined, field?: string) =>
  field && typeof entity?.[field] === "string" ? entity[field] : undefined;
function parse(value: unknown, fields?: Bindings["fields"]): Statement[] {
  const row = record(value);
  const entity = record(row?.entity);
  const text = textOf(entity, fields?.text);
  if (!entity || typeof entity.id !== "string" || text === undefined) return [];
  return [{ id: entity.id, text, entity, outgoing: listOf(row?.outgoing), incoming: listOf(row?.incoming) }];
}

export async function query(ctx: UiComponentContext, op: string | undefined, input: Data, fields?: Bindings["fields"]) {
  if (!op || !ctx.operations.some((entry) => entry.name === op)) return null;
  const response = record(await ctx.invoke(op, input, ctx.signal).catch(() => undefined));
  return Array.isArray(response?.items) ? response.items.flatMap((item) => parse(item, fields)) : null;
}

export function sources(row: Statement, relation?: Bindings["relation"]): Source[] {
  if (!relation) return [];
  const inverse = relation.direction === "inverse";
  const edges = inverse ? (row.incoming ?? []) : row.outgoing;
  const targetKey = inverse ? "fromId" : "toId";
  return edges.flatMap((raw): Source[] => {
    const edge = record(raw);
    if (edge?.redacted === true) return [{ restricted: true }];
    const target = edge?.[targetKey];
    if (!edge || edge.relationType !== relation.id || typeof target !== "string") return [];
    return [{ restricted: false, target, statementId: row.id, evidence: record(edge.evidence), note: str(edge.note) }];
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
  return parse(await ctx.invoke(op, { id }, ctx.signal).catch(() => null), bindings.fields)[0] ?? null;
}
