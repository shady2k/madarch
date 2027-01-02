import { GRAPH_COUNTS_MAX_COLLECTIONS, graphOperation } from "@madarch/contract-graph/operations";
import type { UiComponentContext } from "./runtime.ts";

const countsOperation = graphOperation.counts;

export async function loadCollectionCounts(
  context: Pick<UiComponentContext, "operations" | "invoke" | "signal">,
  collections: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  const unique = [...new Set(collections)];
  if (!unique.length || !context.operations.some(({ name }) => name === countsOperation.name)) return counts;
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += GRAPH_COUNTS_MAX_COLLECTIONS) {
    batches.push(unique.slice(i, i + GRAPH_COUNTS_MAX_COLLECTIONS));
  }
  const caller: Parameters<typeof countsOperation.call>[0] = {
    invoke: (name, input) => context.invoke(name, input, context.signal),
  };
  const values = await Promise.all(
    batches.map((batch) =>
      context.signal.aborted
        ? Promise.resolve(null)
        : countsOperation.call(caller, { collections: batch }).catch(() => null),
    ),
  );
  for (const raw of values) {
    if (!raw) continue;
    const map = countMap(raw);
    for (const name of unique) {
      const count = map[name];
      if (count !== undefined) counts.set(name, count);
    }
  }
  return counts;
}

type CountsResponse = Awaited<ReturnType<typeof countsOperation.call>>;
type RevisionCounts = Extract<CountsResponse, { revision: string }>;
function hasRevision(raw: CountsResponse): raw is RevisionCounts {
  return typeof raw.revision === "string";
}
function countMap(raw: CountsResponse): Readonly<Record<string, number>> {
  return hasRevision(raw) ? raw.counts : raw;
}
