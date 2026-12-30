import { record, type UiComponentContext } from "@madarch/contract-ui";

import { eventRelation, isRelation } from "@madarch/contract-graph";
export { isRelation };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
export const edgeOf = eventRelation;
export function entityNames(items: readonly { labels?: unknown }[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const item of items) {
    for (const [id, label] of Object.entries(record(item.labels) ?? {})) {
      if (typeof label === "string" && label.trim() && !names.has(id)) names.set(id, label);
    }
  }
  return names;
}
export async function searchGraphIds(
  ctx: Pick<UiComponentContext, "operations" | "invoke">,
  query: string,
  sig: AbortSignal,
): Promise<string[]> {
  if (!ctx.operations.some((o) => o.name === "graph.search")) return [];
  const res = record(await ctx.invoke("graph.search", { query, limit: 5 }, sig).catch(() => null));
  const rows = Array.isArray(res?.items) ? (res.items as unknown[]) : [];
  return rows.map((x) => str(record(x)?.id)).filter((v): v is string => v !== undefined);
}
export const matchIds = (names: ReadonlyMap<string, string>, extra: readonly string[], search: string) => {
  const q = search.toLowerCase();
  const local = [...names].filter(([, l]) => l.toLowerCase().includes(q)).map(([id]) => id);
  return [...new Set([...local, ...extra])].filter((id) => id.toLowerCase() !== q).slice(0, 5);
};
