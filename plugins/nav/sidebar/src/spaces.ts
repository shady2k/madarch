import { useEffect, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";

export interface SpaceItem {
  readonly name: string;
  readonly label: string;
}

export interface SpaceGroup {
  readonly space: string;
  readonly items: readonly SpaceItem[];
}

export function groupBySpace(operations: UiComponentContext["operations"]): readonly SpaceGroup[] {
  const map = new Map<string, SpaceItem[]>();
  for (const operation of operations) {
    const metadata = operation.collection;
    if (!metadata) continue;
    const list = map.get(metadata.space) ?? [];
    list.push({ name: operation.name, label: metadata.label });
    map.set(metadata.space, list);
  }
  return [...map.entries()].map(([space, items]) => ({ space, items }));
}

function countOf(value: unknown): number | undefined {
  const obj = record(value);
  if (typeof obj?.total === "number") return obj.total;
  const items: unknown = obj?.items ?? value;
  return Array.isArray(items) ? items.length : undefined;
}

export function useSectionCounts(
  context: UiComponentContext,
  groups: readonly SpaceGroup[],
): ReadonlyMap<string, number> {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  useEffect(() => {
    let active = true;
    const ops = groups.flatMap((g) => g.items.map((i) => i.name));
    void Promise.all(
      ops.map(async (op) => {
        const res = await context.invoke(op, { limit: 1 }, context.signal).catch(() => undefined);
        return [op, countOf(res)] as const;
      }),
    ).then((pairs) => {
      if (!active) return;
      const next = new Map<string, number>();
      for (const [op, n] of pairs) {
        if (n !== undefined) next.set(op, n);
      }
      setCounts(next);
    });
    return () => {
      active = false;
    };
  }, [context, groups]);
  return counts;
}
