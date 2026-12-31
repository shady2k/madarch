import { record } from "./helpers.ts";
import type { UiComponentContext } from "./runtime.ts";

const concurrentCounts = 4;

export async function loadCollectionCounts(
  context: Pick<UiComponentContext, "operations" | "invoke" | "signal">,
  collections: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  if (!context.operations.some(({ name }) => name === "graph.search")) return counts;
  const types = new Map(
    context.operations.flatMap(({ name, entityType }) =>
      entityType && collections.includes(name) ? [[name, entityType] as const] : [],
    ),
  );
  const pending = types.entries();
  async function loadCounts() {
    for (const [name, type] of pending) {
      if (context.signal.aborted) return;
      const result = record(await context.invoke("graph.search", { type, limit: 1 }, context.signal).catch(() => null));
      if (typeof result?.total === "number") counts.set(name, result.total);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrentCounts, types.size) }, loadCounts));
  return counts;
}
