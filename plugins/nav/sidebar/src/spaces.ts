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

type CountCache = WeakMap<UiComponentContext["invoke"], Promise<ReadonlyMap<string, number>>>;
const countsByOperations = new WeakMap<UiComponentContext["operations"], CountCache>();

function fetchSectionCounts(
  groups: readonly SpaceGroup[],
  invoke: UiComponentContext["invoke"],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, number>> {
  const ops = groups.flatMap((g) => g.items.map((i) => i.name));
  return Promise.all(
    ops.map(async (op) => {
      const res = await invoke(op, { limit: 1 }, signal).catch(() => undefined);
      return [op, countOf(res)] as const;
    }),
  ).then((pairs) => {
    const next = new Map<string, number>();
    for (const [op, n] of pairs) {
      if (n !== undefined) next.set(op, n);
    }
    return next;
  });
}

function getSharedCounts(
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
  groups: readonly SpaceGroup[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, number>> {
  let byInvoke = countsByOperations.get(operations);
  if (!byInvoke) {
    byInvoke = new WeakMap();
    countsByOperations.set(operations, byInvoke);
  }
  let pending = byInvoke.get(invoke);
  if (!pending) {
    pending = fetchSectionCounts(groups, invoke, signal);
    byInvoke.set(invoke, pending);
  }
  return pending;
}

export function useSectionCounts(
  context: UiComponentContext,
  groups: readonly SpaceGroup[],
): ReadonlyMap<string, number> {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const { operations, invoke, signal } = context;

  useEffect(() => {
    let active = true;
    void getSharedCounts(operations, invoke, groups, signal).then((next) => {
      if (active) setCounts(next);
    });
    return () => {
      active = false;
    };
  }, [operations, invoke, groups, signal]);

  return counts;
}
