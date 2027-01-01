import { graphOperation } from "@madarch/contract-graph/operations";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { eventRelation, isRelation } from "@madarch/contract-graph";
import type { EventItem } from "./event-row.tsx";

export { isRelation };
export const edgeOf = eventRelation;
export function entityNames(items: readonly Pick<EventItem, "labels">[]): ReadonlyMap<string, string> {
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
  if (!ctx.operations.some((o) => o.name === graphOperation.search.name)) return [];
  const result = await graphOperation.search
    .call({ invoke: (name, input) => ctx.invoke(name, input, sig) }, { query, limit: 5 })
    .catch(() => null);
  return (result?.items ?? [])
    .map((row) => row.id)
    .filter((id): id is string => typeof id === "string" && Boolean(id.trim()));
}
export const matchIds = (names: ReadonlyMap<string, string>, extra: readonly string[], search: string) => {
  const q = search.toLowerCase();
  const local = [...names].filter(([, l]) => l.toLowerCase().includes(q)).map(([id]) => id);
  return [...new Set([...local, ...extra])].filter((id) => id.toLowerCase() !== q).slice(0, 5);
};
