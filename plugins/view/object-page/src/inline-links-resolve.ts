import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";

export interface InlineLink {
  readonly href: string;
  readonly title: string;
}

interface GraphSearchHit {
  readonly id?: unknown;
  readonly type?: unknown;
  readonly key?: unknown;
  readonly title?: unknown;
}

const MAX_SHOW_CHECKS = 5;

function collectionOp(operations: UiComponentContext["operations"], type: unknown) {
  if (typeof type !== "string" || !type) return undefined;
  return operations.find((op) => op.collection && (op.owner === type || op.name === `${type}.list`));
}

function toLink(context: UiComponentContext, item: GraphSearchHit): InlineLink | undefined {
  const op = collectionOp(context.operations, item.type);
  const id = typeof item.id === "string" ? item.id : undefined;
  if (!op || !id) return undefined;
  const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : id;
  return { href: hashHref("collection", op.name, id), title };
}

function isDirectHit(item: GraphSearchHit, token: string): boolean {
  if (item.id === token || item.key === token) return true;
  return typeof item.title === "string" && item.title.trim() === token;
}

function pickUnique(links: readonly InlineLink[]): InlineLink | undefined {
  return links.length === 1 ? links[0] : undefined;
}

async function resolveExactByShow(
  context: UiComponentContext,
  hits: readonly GraphSearchHit[],
  token: string,
  signal: AbortSignal,
): Promise<InlineLink | undefined> {
  if (!context.operations.some((op) => op.name === "graph.show")) return undefined;
  const checked = await Promise.all(
    hits.slice(0, MAX_SHOW_CHECKS).map(async (item) => {
      const id = typeof item.id === "string" ? item.id : "";
      if (!id) return undefined;
      const shown = record(await context.invoke("graph.show", { id, include: ["fields"] }, signal).catch(() => null));
      const fields = record(shown?.fields);
      const exact = fields ? Object.values(fields).some((value) => value === token) : false;
      return exact ? toLink(context, item) : undefined;
    }),
  );
  return pickUnique(checked.filter((link): link is InlineLink => link !== undefined));
}

export async function resolveToken(
  context: UiComponentContext,
  token: string,
  currentId: string,
  signal: AbortSignal,
): Promise<InlineLink | undefined> {
  const res = record(await context.invoke("graph.search", { query: token, limit: 10 }, signal).catch(() => null));
  const rawItems: readonly unknown[] = Array.isArray(res?.items) ? res.items : [];
  const hits: GraphSearchHit[] = [];
  for (const raw of rawItems) {
    const hit = record(raw) as GraphSearchHit | undefined;
    if (hit && hit.id !== currentId) hits.push(hit);
  }
  const direct = hits.filter((item) => isDirectHit(item, token)).map((item) => toLink(context, item));
  const uniqueDirect = pickUnique(direct.filter((link): link is InlineLink => link !== undefined));
  return uniqueDirect ?? resolveExactByShow(context, hits, token, signal);
}
