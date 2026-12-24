import { recordTitle } from "@madarch/contract-i18n";
import { objectHrefForOperation, record, type UiComponentContext } from "@madarch/contract-ui";

export interface ResolvedLink {
  readonly href: string;
  readonly owner: string;
  readonly title: string;
}

export type RelatedLinkMap = ReadonlyMap<string, ResolvedLink>;

type CollectionOp = UiComponentContext["operations"][number];
type DetailOp = CollectionOp & {
  readonly collection: NonNullable<CollectionOp["collection"]> & {
    readonly detail: NonNullable<NonNullable<CollectionOp["collection"]>["detail"]>;
  };
};

function isDetailOp(op: CollectionOp): op is DetailOp {
  return Boolean(op.collection?.detail && op.name.endsWith(".list"));
}

function opPrefix(op: DetailOp): string {
  return op.name.slice(0, -5);
}

function matchesDeclaredPrefix(op: DetailOp, id: string): boolean {
  const prefix = op.collection.idPrefix;
  return typeof prefix === "string" && prefix.length > 0 && id.startsWith(prefix);
}

function orderOpsForId(ops: readonly DetailOp[], id: string): readonly DetailOp[] {
  const byDeclared = ops
    .filter((op) => matchesDeclaredPrefix(op, id))
    .sort((a, b) => (b.collection.idPrefix?.length ?? 0) - (a.collection.idPrefix?.length ?? 0));
  const declaredSet = new Set(byDeclared);
  const byOp = ops.filter((op) => !declaredSet.has(op) && id.startsWith(`${opPrefix(op)}-`));
  const preferred = [...byDeclared, ...byOp];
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

function entityTitle(entity: Readonly<Record<string, unknown>>, op: DetailOp, id: string): string {
  const titleField = op.collection.detail.titleField ?? op.collection.titleField ?? op.collection.columns[0];
  const value = titleField ? entity[titleField] : undefined;
  return recordTitle(op.owner, value, id);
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
    if (entity) {
      const href = objectHrefForOperation(context.operations, op.name, id);
      if (href) return { href, owner: op.owner, title: entityTitle(entity, op, id) };
    }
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
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, unique.length) }, async () => {
      while (!signal.aborted) {
        const id = unique[next++];
        if (id === undefined) return;
        const link = await resolveOne(context, ops, id, signal);
        if (link) links.set(id, link);
      }
    }),
  );
  return links;
}
