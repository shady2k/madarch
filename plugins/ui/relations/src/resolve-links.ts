import { recordTitle } from "@madarch/contract-i18n";
import { objectHrefForOperation, record, type UiComponentContext } from "@madarch/contract-ui";

export interface ResolvedLink {
  readonly href: string;
  readonly owner: string;
  readonly title: string;
}

export type RelatedLinkMap = ReadonlyMap<string, ResolvedLink>;

export interface RelationResolution {
  readonly links: RelatedLinkMap;
  /** Ids whose lookup completed: either a resolved link or a confirmed miss. */
  readonly settled: ReadonlySet<string>;
}

export interface ResolveRelatedLinksOptions {
  /** Batch operation declared by the public component binding, if available. */
  readonly batchOperation?: string | undefined;
}

const BATCH_SIZE = 200;
const MAX_CONCURRENCY = 4;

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

function isNotFoundError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  return (err as { status?: unknown }).status === 404;
}

function batchLink(context: UiComponentContext, byPrefix: ReadonlyMap<string, DetailOp>, id: string, raw: unknown) {
  const node = record(raw);
  const entityType = node?.["entityType"];
  if (typeof entityType !== "string") return undefined;
  const op = byPrefix.get(entityType);
  if (!op) return undefined;
  const href = objectHrefForOperation(context.operations, op.name, id);
  return href ? { href, owner: op.owner, title: recordTitle(op.owner, node?.["title"], id) } : undefined;
}

async function resolveWithBatch(
  context: UiComponentContext,
  ops: readonly DetailOp[],
  ids: readonly string[],
  signal: AbortSignal,
  operation: string,
): Promise<RelationResolution> {
  const links = new Map<string, ResolvedLink>();
  const settled = new Set<string>();
  const byPrefix = new Map(ops.map((op) => [op.entityType ?? opPrefix(op), op]));
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    if (signal.aborted) break;
    const chunk = ids.slice(i, i + BATCH_SIZE);
    let raw: unknown;
    try {
      raw = await context.invoke(operation, { ids: chunk }, signal);
    } catch {
      break;
    }
    const body = record(raw);
    if (!body) continue;
    for (const id of chunk) {
      settled.add(id);
      const link = batchLink(context, byPrefix, id, body[id]);
      if (link) links.set(id, link);
    }
  }
  return { links, settled };
}

async function resolveRegistered(
  context: UiComponentContext,
  ops: readonly DetailOp[],
  id: string,
  signal: AbortSignal,
) {
  const registered = ops.filter((op) => op.entityType !== undefined);
  if (!registered.length) return undefined;
  const shown = record(await context.invoke("graph.show", { id }, signal).catch(() => null));
  const link =
    shown?.status === "found" && shown.id === id
      ? batchLink(context, new Map(registered.map((op) => [op.entityType ?? opPrefix(op), op])), id, {
          entityType: shown.type,
          title: shown.title,
        })
      : undefined;
  return link ? { link, settled: true } : undefined;
}

async function resolveOne(
  context: UiComponentContext,
  ops: readonly DetailOp[],
  id: string,
  signal: AbortSignal,
): Promise<{ readonly link?: ResolvedLink; readonly settled: boolean }> {
  for (const op of orderOpsForId(ops, id).filter((entry) => !entry.entityType)) {
    if (signal.aborted) return { settled: false };
    const { detail } = op.collection;
    let raw: unknown;
    try {
      raw = await context.invoke(detail.operation, { [detail.inputField]: id }, signal);
    } catch (err) {
      if (isNotFoundError(err)) continue;
      return { settled: false };
    }
    const entity = extractEntity(raw, op, id);
    if (entity) {
      const href = objectHrefForOperation(context.operations, op.name, id);
      if (href) return { link: { href, owner: op.owner, title: entityTitle(entity, op, id) }, settled: true };
    }
  }
  return { settled: !signal.aborted };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !signal.aborted) {
      const idx = next++;
      const item = items[idx];
      if (item === undefined) break;
      results.push(await fn(item));
    }
  });
  await Promise.all(workers);
  return results;
}

async function resolveFallback(
  context: UiComponentContext,
  ops: readonly DetailOp[],
  unique: readonly string[],
  signal: AbortSignal,
  { links, settled }: { links: Map<string, ResolvedLink>; settled: Set<string> },
) {
  const useGraph = context.operations.some((op) => op.name === "graph.show");
  const resolved = await mapWithConcurrency(unique, MAX_CONCURRENCY, signal, async (id) => {
    const registered = useGraph ? await resolveRegistered(context, ops, id, signal) : undefined;
    return { id, ...(registered ?? (await resolveOne(context, ops, id, signal))) };
  });
  for (const entry of resolved) {
    if (entry.settled) settled.add(entry.id);
    if (entry.link) links.set(entry.id, entry.link);
  }
  return { links, settled };
}

export async function resolveRelatedLinksDetailed(
  context: UiComponentContext,
  ids: readonly string[],
  signal: AbortSignal = context.signal,
  options: ResolveRelatedLinksOptions = {},
): Promise<RelationResolution> {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  const links = new Map<string, ResolvedLink>();
  const settled = new Set<string>();
  if (!unique.length || signal.aborted) return { links, settled };
  const ops = context.operations.filter(isDetailOp);
  if (!ops.length) return { links, settled };
  const batchOperation = options.batchOperation;
  if (batchOperation && context.operations.some((op) => op.name === batchOperation)) {
    return resolveWithBatch(context, ops, unique, signal, batchOperation);
  }
  return resolveFallback(context, ops, unique, signal, { links, settled });
}

export async function resolveRelatedLinks(
  context: UiComponentContext,
  ids: readonly string[],
  signal: AbortSignal = context.signal,
  options: ResolveRelatedLinksOptions = {},
): Promise<RelatedLinkMap> {
  return (await resolveRelatedLinksDetailed(context, ids, signal, options)).links;
}
