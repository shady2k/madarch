import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";
import { objectTitle } from "./sections.tsx";

interface Link {
  readonly href: string;
  readonly title: string;
}

export type RelatedLinks = ReadonlyMap<string, Link>;
type CollectionOp = UiComponentContext["operations"][number];
type Lookup = { readonly ids: Set<string>; readonly links: Map<string, Link> };

function extractRows(raw: unknown): { readonly rows: unknown[]; readonly total?: number } {
  if (Array.isArray(raw)) return { rows: raw, total: raw.length };
  const page = record(raw);
  const rows = Array.isArray(page?.items) ? (page.items as unknown[]) : [];
  return typeof page?.total === "number" ? { rows, total: page.total } : { rows };
}

function addLink(item: unknown, op: CollectionOp, idField: string, { ids, links }: Lookup): void {
  const row = record(item);
  const id = row?.[idField];
  if (!row || typeof id !== "string" || !ids.delete(id) || !op.collection) return;
  links.set(id, {
    href: hashHref("collection", op.name, id),
    title: objectTitle(row, op.collection.detail?.titleField, op.collection.label),
  });
}

function collectLinks(rows: unknown[], op: CollectionOp, lookup: Lookup): void {
  if (!op.collection) return;
  const idField = op.collection.detail?.idField ?? "id";
  for (const item of rows) addLink(item, op, idField, lookup);
}

async function scanCollection(context: UiComponentContext, op: CollectionOp, lookup: Lookup): Promise<void> {
  let offset = 0;
  while (lookup.ids.size && !context.signal.aborted) {
    const raw = await context.invoke(op.name, { limit: 500, offset }, context.signal).catch(() => null);
    const { rows, total } = extractRows(raw);
    if (!rows.length) return;
    collectLinks(rows, op, lookup);
    offset += rows.length;
    if (total === undefined || offset >= total) return;
  }
}

export async function relatedLinks(context: UiComponentContext, ids: readonly string[]): Promise<RelatedLinks> {
  const lookup: Lookup = { ids: new Set(ids), links: new Map<string, Link>() };
  if (!lookup.ids.size) return lookup.links;
  const ops = context.operations.filter((op) => op.collection?.detail && op.name.endsWith(".list"));
  await Promise.all(ops.map((op) => scanCollection(context, op, lookup)));
  return lookup.links;
}
