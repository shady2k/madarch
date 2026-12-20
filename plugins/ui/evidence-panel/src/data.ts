import { record, type UiComponentContext } from "@madarch/contract-ui";

export type Data = Readonly<Record<string, unknown>>;
export type Statement = { id: string; text: string; entity: Data; outgoing: readonly unknown[] };
export type Source =
  | { restricted: true }
  | { restricted: false; target: string; statementId: string; evidence: Data | undefined; note: string | undefined };
export const str = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

function parse(value: unknown): Statement[] {
  const row = record(value);
  const entity = record(row?.entity);
  if (!entity || typeof entity.id !== "string" || typeof entity.text !== "string") return [];
  return [{ id: entity.id, text: entity.text, entity, outgoing: Array.isArray(row?.outgoing) ? row.outgoing : [] }];
}

export async function query(ctx: UiComponentContext, operation: string, input: Data) {
  if (!ctx.operations.some((op) => op.name === operation)) return null;
  const response = record(await ctx.invoke(operation, input, ctx.signal).catch(() => undefined));
  return Array.isArray(response?.items) ? response.items.flatMap(parse) : null;
}

export function sources(row: Statement): Source[] {
  return row.outgoing.flatMap((raw): Source[] => {
    const edge = record(raw);
    if (edge?.redacted === true) return [{ restricted: true }];
    if (edge?.relationType !== "grounded-in" || typeof edge.toId !== "string") return [];
    return [
      {
        restricted: false,
        target: edge.toId,
        statementId: row.id,
        evidence: record(edge.evidence),
        note: str(edge.note),
      },
    ];
  });
}

export async function readSource(ctx: UiComponentContext, id: string) {
  const type = id.slice(0, id.lastIndexOf("-"));
  const operation = ctx.operations.find((entry) => entry.collection?.detail?.operation === `${type}.get`);
  const detail = operation?.collection?.detail;
  if (!operation || !detail || !ctx.operations.some((entry) => entry.name === detail.operation)) return null;
  const title = await sourceTitle(ctx, id, detail);
  return title ? { operation: operation.name, title } : null;
}

type Detail = NonNullable<NonNullable<UiComponentContext["operations"][number]["collection"]>["detail"]>;
async function sourceTitle(ctx: UiComponentContext, id: string, detail: Detail) {
  const result = record(await ctx.invoke(detail.operation, { [detail.inputField]: id }, ctx.signal).catch(() => null));
  const entity = detail.entityField ? record(result?.[detail.entityField]) : result;
  return entity ? (str(entity[detail.titleField ?? "title"]) ?? id) : null;
}

export async function loadStatement(ctx: UiComponentContext, id: string) {
  if (!ctx.operations.some((op) => op.name === "statement.get")) return null;
  return parse(await ctx.invoke("statement.get", { id }, ctx.signal).catch(() => null))[0] ?? null;
}
