import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { EdgeListCard, GROUP_PAGE_SIZE, groupEdgesByType, type EdgeGroup, type EdgeRecord } from "./edge-card.tsx";
import { readPresentation, relationSources, t, type RelationSourceMap, type RelationsBindings } from "./messages.ts";
import { resolveRelatedLinksDetailed, type RelatedLinkMap, type ResolvedLink } from "./resolve-links.ts";

export type { EdgeRecord };

interface EdgeListsProps {
  readonly context: UiComponentContext;
  readonly owner?: string;
  readonly outgoingEdges?: readonly EdgeRecord[];
  readonly incomingEdges?: readonly EdgeRecord[];
  readonly hideEmpty?: boolean;
  readonly outgoingTitle?: string;
  readonly incomingTitle?: string;
  readonly canUnlink?: boolean;
  readonly onUnlink?: (edge: EdgeRecord) => void;
  readonly unlinkLabel?: string;
  readonly presentation?: unknown;
  readonly bindings?: RelationsBindings;
}

function visibleUnresolvedIds(
  groups: readonly EdgeGroup[],
  limits: Readonly<Record<string, number>>,
): readonly string[] {
  const ids: string[] = [];
  for (const group of groups) {
    const limit = limits[group.relationType] ?? GROUP_PAGE_SIZE;
    for (const edge of group.edges.slice(0, limit)) {
      if (!edge.targetHref && edge.targetId) ids.push(edge.targetId);
    }
  }
  return ids;
}

interface ResolveStore {
  readonly operations: UiComponentContext["operations"];
  generation: number;
  readonly settled: Set<string>;
  readonly links: Map<string, ResolvedLink>;
  readonly inFlight: Set<string>;
  readonly controllers: Set<AbortController>;
}

function createStore(operations: UiComponentContext["operations"]): ResolveStore {
  return {
    operations,
    generation: 0,
    settled: new Set(),
    links: new Map(),
    inFlight: new Set(),
    controllers: new Set(),
  };
}

function useResolvedLinks(context: UiComponentContext, ids: readonly string[], bindings?: RelationsBindings) {
  const storeRef = useRef<ResolveStore>(createStore(context.operations));
  if (storeRef.current.operations !== context.operations) {
    for (const controller of storeRef.current.controllers) controller.abort();
    const next = createStore(context.operations);
    next.generation = storeRef.current.generation + 1;
    storeRef.current = next;
  }
  const store = storeRef.current;
  const [state, setState] = useState<{ readonly links: RelatedLinkMap; readonly loading: boolean }>(() => ({
    links: new Map(),
    loading: ids.length > 0,
  }));
  const missing = useMemo(() => {
    const uniq = new Set<string>();
    for (const id of ids) {
      if (!store.settled.has(id) && !store.inFlight.has(id)) uniq.add(id);
    }
    return [...uniq];
  }, [ids, store]);
  const key = missing.join("\0");
  const batchOperation = bindings?.operations?.nodes;
  useEffect(() => {
    const current = storeRef.current;
    if (current !== store) return;
    if (!missing.length) {
      setState((prev) =>
        prev.loading || prev.links.size !== current.links.size
          ? { links: new Map(current.links), loading: current.inFlight.size > 0 }
          : prev,
      );
      return;
    }
    for (const id of missing) current.inFlight.add(id);
    const generation = current.generation;
    const controller = new AbortController();
    current.controllers.add(controller);
    setState({ links: new Map(current.links), loading: true });
    const signal = AbortSignal.any([context.signal, controller.signal]);
    const options = batchOperation ? { batchOperation } : {};
    void resolveRelatedLinksDetailed(context, missing, signal, options).then(
      (result) => {
        current.controllers.delete(controller);
        if (current.generation !== generation) return;
        for (const id of missing) current.inFlight.delete(id);
        for (const id of result.settled) {
          current.settled.add(id);
          const link = result.links.get(id);
          if (link) current.links.set(id, link);
        }
        setState({ links: new Map(current.links), loading: current.inFlight.size > 0 });
      },
      () => {
        current.controllers.delete(controller);
        if (current.generation !== generation) return;
        for (const id of missing) current.inFlight.delete(id);
        setState({ links: new Map(current.links), loading: current.inFlight.size > 0 });
      },
    );
  }, [context, store, key, batchOperation]);
  useEffect(
    () => () => {
      const current = storeRef.current;
      current.generation++;
      for (const controller of current.controllers) controller.abort();
      current.controllers.clear();
    },
    [],
  );
  return state;
}

function sharedCardProps(p: EdgeListsProps, links: RelatedLinkMap, loading: boolean, sources: RelationSourceMap) {
  return {
    context: p.context,
    links,
    loading,
    sources,
    ...(p.owner && { owner: p.owner }),
    preset: readPresentation(p.presentation ?? p.context.props?.presentation),
    hideEmpty: Boolean(p.hideEmpty),
    canUnlink: Boolean(p.canUnlink),
    ...(p.onUnlink ? { onUnlink: p.onUnlink } : {}),
    unlinkLabel: p.unlinkLabel ?? t("delete"),
  };
}

export function EdgeRelationLists(p: EdgeListsProps): ReactElement | null {
  const [outgoing, incoming] = [p.outgoingEdges ?? [], p.incomingEdges ?? []];
  const outGroups = useMemo(() => groupEdgesByType(outgoing), [outgoing]);
  const inGroups = useMemo(() => groupEdgesByType(incoming), [incoming]);
  const [outLimits, setOutLimits] = useState<Readonly<Record<string, number>>>({});
  const [inLimits, setInLimits] = useState<Readonly<Record<string, number>>>({});
  const showMoreOut = useCallback((type: string) => {
    setOutLimits((prev) => ({ ...prev, [type]: (prev[type] ?? GROUP_PAGE_SIZE) + GROUP_PAGE_SIZE }));
  }, []);
  const showMoreIn = useCallback((type: string) => {
    setInLimits((prev) => ({ ...prev, [type]: (prev[type] ?? GROUP_PAGE_SIZE) + GROUP_PAGE_SIZE }));
  }, []);
  const unresolved = useMemo(
    () => [...visibleUnresolvedIds(outGroups, outLimits), ...visibleUnresolvedIds(inGroups, inLimits)],
    [outGroups, outLimits, inGroups, inLimits],
  );
  const sources = useMemo(() => relationSources(p.context.operations), [p.context.operations]);
  const { links, loading } = useResolvedLinks(p.context, unresolved, p.bindings ?? p.context.props?.relations);
  if (p.hideEmpty && !outgoing.length && !incoming.length) return null;
  const shared = sharedCardProps(p, links, loading, sources);
  return (
    <div className="flex flex-col gap-3">
      <EdgeListCard
        {...shared}
        direction="forward"
        title={p.outgoingTitle ?? t("outgoing-links")}
        groups={outGroups}
        totalEdges={outgoing.length}
        visibleLimits={outLimits}
        onShowMore={showMoreOut}
      />
      <EdgeListCard
        {...shared}
        direction="inverse"
        title={p.incomingTitle ?? t("incoming-links")}
        groups={inGroups}
        totalEdges={incoming.length}
        visibleLimits={inLimits}
        onShowMore={showMoreIn}
      />
    </div>
  );
}
