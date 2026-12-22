import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";

export interface ResolvedLink {
  readonly href: string;
  readonly title: string;
}

export type RelatedLinkMap = ReadonlyMap<string, ResolvedLink>;

type CollectionOp = UiComponentContext["operations"][number];
type DetailOp = CollectionOp & {
  readonly collection: NonNullable<CollectionOp["collection"]> & {
    readonly detail: NonNullable<NonNullable<CollectionOp["collection"]>["detail"]>;
  };
};

const SHORT_PREFIX: Readonly<Record<string, string>> = {
  tsk: "task",
  cmp: "component",
  dgm: "diagram",
  ms: "milestone",
  doc: "document",
  req: "requirement",
  uc: "use-case",
  gt: "glossary-term",
  oq: "open-question",
};

function isDetailOp(op: CollectionOp): op is DetailOp {
  return Boolean(op.collection?.detail && op.name.endsWith(".list"));
}

function opPrefix(op: DetailOp): string {
  return op.name.slice(0, -5);
}

function guessPrefix(id: string): string | undefined {
  const dash = id.indexOf("-");
  if (dash <= 0) return undefined;
  const head = id.slice(0, dash);
  return SHORT_PREFIX[head] ?? head;
}

function orderOpsForId(ops: readonly DetailOp[], id: string): readonly DetailOp[] {
  const guessed = guessPrefix(id);
  if (!guessed) return ops;
  const preferred = ops.filter((op) => opPrefix(op) === guessed || id.startsWith(`${opPrefix(op)}-`));
  if (!preferred.length) return ops;
  const preferredSet = new Set(preferred);
  return [...preferred, ...ops.filter((op) => !preferredSet.has(op))];
}

function extractEntity(raw: unknown, op: DetailOp, id: string): Record<string, unknown> | undefined {
  const body = record(raw);
  if (!body) return undefined;
  const { detail } = op.collection;
  const entity = detail.entityField ? record(body[detail.entityField]) : body;
  if (!entity) return undefined;
  const idField = detail.idField || "id";
  return entity[idField] === id ? entity : undefined;
}

function entityTitle(entity: Readonly<Record<string, unknown>>, op: DetailOp): string {
  const titleField = op.collection.detail.titleField ?? op.collection.columns[0] ?? "title";
  const value = entity[titleField] ?? entity.title ?? entity.name;
  return typeof value === "string" && value.trim() ? value : op.collection.label;
}

async function resolveOne(
  context: UiComponentContext,
  ops: readonly DetailOp[],
  id: string,
  signal: AbortSignal,
): Promise<ResolvedLink | undefined> {
  for (const op of orderOpsForId(ops, id)) {
    if (signal.aborted) return undefined;
    const { detail } = op.collection;
    const raw = await context.invoke(detail.operation, { [detail.inputField]: id }, signal).catch(() => null);
    const entity = extractEntity(raw, op, id);
    if (entity) return { href: hashHref("collection", op.name, id), title: entityTitle(entity, op) };
  }
  return undefined;
}

export async function resolveRelatedLinks(
  context: UiComponentContext,
  ids: readonly string[],
  signal: AbortSignal = context.signal,
): Promise<RelatedLinkMap> {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  const links = new Map<string, ResolvedLink>();
  if (!unique.length || signal.aborted) return links;
  const ops = context.operations.filter(isDetailOp);
  if (!ops.length) return links;
  const entries = await Promise.all(
    unique.map(async (id) => [id, await resolveOne(context, ops, id, signal)] as const),
  );
  for (const [id, link] of entries) {
    if (link) links.set(id, link);
  }
  return links;
}
