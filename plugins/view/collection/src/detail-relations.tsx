import { useEffect, useState, type ReactElement } from "react";
import { hashHref, record, text, type UiBadgeProps, type UiComponentContext } from "@madarch/contract-ui";
import type { DetailRelation, LoadedDetail } from "./detail-data.ts";
import { relationLabel } from "./messages.ts";

interface ResolvedLink {
  readonly href: string;
  readonly title: string;
}

type RelatedLinkMap = ReadonlyMap<string, ResolvedLink>;
type CollectionOp = UiComponentContext["operations"][number];

function rowTitle(row: Record<string, unknown>, col: NonNullable<CollectionOp["collection"]>): string {
  const titleField = col.detail?.titleField ?? col.columns[0] ?? "title";
  return text(row[titleField] ?? row.title ?? row.name) || col.label;
}

function addLink(
  item: unknown,
  op: CollectionOp,
  idField: string,
  ids: Set<string>,
  links: Map<string, ResolvedLink>,
): void {
  const row = record(item);
  const id = row?.[idField];
  if (!row || typeof id !== "string" || !ids.delete(id) || !op.collection) return;
  links.set(id, { href: hashHref("collection", op.name, id), title: rowTitle(row, op.collection) });
}

function collectLinks(rows: unknown[], op: CollectionOp, ids: Set<string>, links: Map<string, ResolvedLink>): void {
  if (!op.collection) return;
  const idField = op.collection.detail?.idField ?? "id";
  for (const item of rows) addLink(item, op, idField, ids, links);
}

function extractPage(raw: unknown): { readonly rows: unknown[]; readonly done: boolean } {
  if (Array.isArray(raw)) return { rows: raw, done: true };
  const page = record(raw);
  const rows = Array.isArray(page?.items) ? (page.items as unknown[]) : [];
  const total = typeof page?.total === "number" ? page.total : undefined;
  return { rows, done: total === undefined || rows.length === 0 };
}

async function scanCollection(
  context: UiComponentContext,
  op: CollectionOp,
  ids: Set<string>,
  links: Map<string, ResolvedLink>,
): Promise<void> {
  let offset = 0;
  while (ids.size && !context.signal.aborted) {
    const raw = await context.invoke(op.name, { limit: 500, offset }, context.signal).catch(() => null);
    const { rows, done } = extractPage(raw);
    if (!rows.length) return;
    collectLinks(rows, op, ids, links);
    offset += rows.length;
    const total = record(raw)?.total;
    if (done || (typeof total === "number" && offset >= total)) return;
  }
}

async function resolveRelatedLinks(context: UiComponentContext, ids: readonly string[]): Promise<RelatedLinkMap> {
  const remaining = new Set(ids);
  const links = new Map<string, ResolvedLink>();
  if (!remaining.size) return links;
  const ops = context.operations.filter((op) => op.collection?.detail && op.name.endsWith(".list"));
  await Promise.all(ops.map((op) => scanCollection(context, op, remaining, links)));
  return links;
}

export function useSheetLinks(context: UiComponentContext, detail: LoadedDetail): RelatedLinkMap {
  const [links, setLinks] = useState<RelatedLinkMap>(new Map());
  useEffect(() => {
    const ids = [...detail.outgoing, ...detail.incoming].map((edge) => edge.targetId);
    if (!ids.length) {
      setLinks(new Map());
      return;
    }
    let active = true;
    void resolveRelatedLinks(context, ids).then((next) => {
      if (active) setLinks(next);
    });
    return () => {
      active = false;
    };
  }, [context, detail]);
  return links;
}

export function RelationList({
  context,
  title,
  items,
  links,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly items: readonly DetailRelation[];
  readonly links: RelatedLinkMap;
}): ReactElement | null {
  if (!items.length) return null;
  const Card = context.component("ui.card");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Card
      title={title}
      content={
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">
          {items.map((edge) => {
            const link = links.get(edge.targetId);
            return (
              <li key={edge.id} className="flex flex-wrap items-center gap-2">
                <Badge>{relationLabel(edge.relationType)}</Badge>
                {link ? (
                  <a href={link.href} className="break-words text-ink underline underline-offset-2">
                    {link.title}
                  </a>
                ) : (
                  <span className="break-all text-ink">{edge.targetId}</span>
                )}
                {edge.note ? <span className="text-muted">{`— ${edge.note}`}</span> : null}
              </li>
            );
          })}
        </ul>
      }
    />
  );
}
