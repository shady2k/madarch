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

type CountCache = WeakMap<UiComponentContext["invoke"], Promise<ReadonlyMap<string, number>>>;
const countsByOperations = new WeakMap<UiComponentContext["operations"], CountCache>();

async function fetchSectionCounts(
  groups: readonly SpaceGroup[],
  invoke: UiComponentContext["invoke"],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, number>> {
  const collections = groups
    .flatMap((group) => group.items.map((item) => item.name))
    .filter((name) => name.endsWith(".list"));
  const value = record(await invoke("graph.counts", { collections }, signal));
  const counts = new Map<string, number>();
  for (const name of collections) {
    const count = value?.[name];
    if (typeof count === "number") counts.set(name, count);
  }
  return counts;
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
    const cache = byInvoke;
    pending = fetchSectionCounts(groups, invoke, signal).catch(() => {
      cache.delete(invoke);
      return new Map<string, number>();
    });
    byInvoke.set(invoke, pending);
  }
  return pending;
}

export function useSectionCounts(
  context: UiComponentContext,
  groups: readonly SpaceGroup[],
): ReadonlyMap<string, number> {
  const [result, setResult] = useState<{
    operations: UiComponentContext["operations"];
    counts: ReadonlyMap<string, number>;
  }>();
  const { operations, invoke, signal } = context;

  useEffect(() => {
    if (!groups.length || !operations.some(({ name }) => name === "graph.counts")) return;
    let active = true;
    void getSharedCounts(operations, invoke, groups, signal).then((next) => {
      if (active) setResult({ operations, counts: next });
    });
    return () => {
      active = false;
    };
  }, [operations, invoke, groups, signal]);

  return result?.operations === operations ? result.counts : new Map();
}
