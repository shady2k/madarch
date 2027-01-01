import { useEffect, useMemo, useState } from "react";
import {
  graphCountTopic,
  graphCountVersion,
  loadCollectionCounts,
  loadQueryHrefs,
  orderByRole,
  record,
  type UiComponentContext,
  type UiRoleDefinition,
} from "@madarch/contract-ui";
import { groupRank, resolveNavGroup, type NavGroupKind, type SidebarConfig } from "./areas.ts";

export interface SpaceItem {
  readonly name: string;
  readonly label: string;
  readonly space: string;
}

export interface SpaceGroup {
  readonly key: string;
  readonly kind: NavGroupKind;
  readonly id: string;
  readonly label: string;
  readonly items: readonly SpaceItem[];
}

export function groupBySpace(
  operations: UiComponentContext["operations"],
  config: SidebarConfig,
  role?: UiRoleDefinition,
): readonly SpaceGroup[] {
  const map = new Map<string, { kind: NavGroupKind; id: string; label: string; items: SpaceItem[] }>();
  for (const operation of operations) {
    const metadata = operation.collection;
    if (!metadata || config.standaloneCollections.has(operation.name)) continue;
    const target = resolveNavGroup(operation.name, metadata.space, config);
    const entry = map.get(target.key) ?? { kind: target.kind, id: target.id, label: target.label, items: [] };
    entry.items.push({ name: operation.name, label: metadata.label, space: metadata.space });
    map.set(target.key, entry);
  }
  const groups = [...map.entries()]
    .map(([key, entry]) => ({
      key,
      kind: entry.kind,
      id: entry.id,
      label: entry.label,
      items: entry.items.sort((a, b) => a.label.localeCompare(b.label)),
    }))
    .sort((a, b) => groupRank(a, config) - groupRank(b, config));
  return orderByRole(groups, (group) => group.id, role);
}

type CountCache = WeakMap<UiComponentContext["invoke"], Promise<ReadonlyMap<string, number>>>;
const countsByOperations = new WeakMap<UiComponentContext["operations"], CountCache>();

function collectCountTargets(
  groups: readonly SpaceGroup[],
  operations: UiComponentContext["operations"],
  config: SidebarConfig,
): readonly string[] {
  const names = new Set(groups.flatMap((group) => group.items.map((item) => item.name)));
  for (const op of Object.values(config.pageCountOps)) {
    if (operations.some(({ name }) => name === op)) names.add(op);
  }
  return [...names];
}

function getSharedCounts(
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
  collections: readonly string[],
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
    const counts = loadCollectionCounts({ operations, invoke, signal }, collections);
    pending = counts.catch(() => {
      cache.delete(invoke);
      return new Map<string, number>();
    });
    byInvoke.set(invoke, pending);
    const cached = pending;
    void cached.then(() => {
      if (byInvoke.get(invoke) === cached) byInvoke.delete(invoke);
    });
  }
  return pending;
}

const LIVE_DEBOUNCE_MS = 200;

function hasCompleteCounts(payload: unknown, collections: readonly string[]): boolean {
  const live = record(record(payload)?.counts);
  return Boolean(live && collections.length > 0 && collections.every((name) => typeof live[name] === "number"));
}

function useLiveRefreshTick(
  subscribeEvent: UiComponentContext["subscribeEvent"],
  collectionsKey: string,
  signal: AbortSignal,
): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!subscribeEvent) return;
    const collections = collectionsKey ? collectionsKey.split("\0") : [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (signal.aborted) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (!signal.aborted) setTick((n) => n + 1);
      }, LIVE_DEBOUNCE_MS);
    };
    const offCounts = subscribeEvent("graph.counts.live", "1.0.0", (payload) => {
      const data = record(payload);
      if (typeof data?.revision === "string" && !hasCompleteCounts(payload, collections)) schedule();
    });
    const offFill = subscribeEvent("fill.changed", "1.0.0", schedule);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      offFill();
      offCounts();
    };
  }, [subscribeEvent, collectionsKey, signal]);
  return tick;
}

function readLiveCounts(payload: unknown, collections: readonly string[]): ReadonlyMap<string, number> | undefined {
  const live = record(record(payload)?.counts);
  if (!live) return undefined;
  const counts = new Map<string, number>();
  for (const name of collections) {
    const count = live[name];
    if (typeof count === "number") counts.set(name, count);
  }
  return counts.size > 0 ? counts : undefined;
}

export function useSectionCounts(
  context: UiComponentContext,
  groups: readonly SpaceGroup[],
  config: SidebarConfig,
): ReadonlyMap<string, number> {
  const [result, setResult] = useState<{
    operations: UiComponentContext["operations"];
    counts: ReadonlyMap<string, number>;
  }>();
  const { operations, invoke, signal, subscribeEvent } = context;
  const collections = useMemo(() => collectCountTargets(groups, operations, config), [groups, operations, config]);
  const collectionsKey = collections.join("\0");
  const liveTick = useLiveRefreshTick(subscribeEvent, collectionsKey, signal);

  useEffect(() => {
    const canCount = operations.some(({ name }) => name === "graph.counts");
    if (!collections.length || !canCount) return;
    let active = true;
    let receivedLive = false;
    const off = subscribeEvent?.(graphCountTopic, graphCountVersion, (payload) => {
      if (!active || signal.aborted) return;
      const counts = readLiveCounts(payload, collections);
      if (!counts) return;
      if (hasCompleteCounts(payload, collections)) receivedLive = true;
      setResult((prev) => {
        if (!prev || prev.operations !== operations || hasCompleteCounts(payload, collections)) {
          return { operations, counts };
        }
        return { operations, counts: new Map([...prev.counts, ...counts]) };
      });
    });
    void getSharedCounts(operations, invoke, collections, signal).then((next) => {
      if (active && !signal.aborted && !receivedLive) setResult({ operations, counts: next });
    });
    return () => {
      active = false;
      off?.();
    };
  }, [operations, invoke, collections, signal, subscribeEvent, context.route, liveTick]);

  return result?.operations === operations ? result.counts : new Map();
}

export function useQueryHrefs(context: UiComponentContext): ReadonlyMap<string, string> {
  const [result, setResult] = useState<{
    operations: UiComponentContext["operations"];
    hrefs: ReadonlyMap<string, string>;
  }>();
  const { operations, invoke, signal, objectRouteAvailable } = context;
  useEffect(() => {
    if (objectRouteAvailable === false) return;
    let active = true;
    void loadQueryHrefs(operations, invoke, signal, objectRouteAvailable === true).then((hrefs) => {
      if (active) setResult({ operations, hrefs });
    });
    return () => {
      active = false;
    };
  }, [operations, invoke, signal, objectRouteAvailable]);
  return objectRouteAvailable !== false && result?.operations === operations ? result.hrefs : new Map();
}
