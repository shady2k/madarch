import { record } from "./helpers.ts";
import type { UiComponentContext } from "./runtime.ts";

const GRAPH_COUNTS_BATCH_SIZE = 256;

export async function loadCollectionCounts(
  context: Pick<UiComponentContext, "operations" | "invoke" | "signal">,
  collections: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  const unique = [...new Set(collections)];
  if (!unique.length || !context.operations.some(({ name }) => name === "graph.counts")) return counts;
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += GRAPH_COUNTS_BATCH_SIZE) {
    batches.push(unique.slice(i, i + GRAPH_COUNTS_BATCH_SIZE));
  }
  const values = await Promise.all(
    batches.map((batch) =>
      context.signal.aborted
        ? Promise.resolve(null)
        : context.invoke("graph.counts", { collections: batch }, context.signal).catch(() => null),
    ),
  );
  for (const raw of values) {
    const value = record(raw);
    if (!value) continue;
    const map = record(value.counts) ?? value;
    for (const name of unique) {
      const count = map[name];
      if (typeof count === "number") counts.set(name, count);
    }
  }
  return counts;
}
