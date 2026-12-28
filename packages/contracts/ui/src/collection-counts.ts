import { record } from "./helpers.ts";
import type { UiComponentContext } from "./runtime.ts";

export async function loadCollectionCounts(
  context: Pick<UiComponentContext, "operations" | "invoke" | "signal">,
  collections: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (!collections.length || !context.operations.some(({ name }) => name === "graph.counts")) return new Map();
  const value = record(await context.invoke("graph.counts", { collections }, context.signal).catch(() => null));
  const map = new Map<string, number>();
  for (const name of collections) {
    const count = value?.[name];
    if (typeof count === "number") map.set(name, count);
  }
  return map;
}
