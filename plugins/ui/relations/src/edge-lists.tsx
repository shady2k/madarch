import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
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
  readonly context: UiComponentContext;
  readonly batchOperation: string | undefined;
  generation: number;
  readonly settled: Set<string>;
  readonly links: Map<string, ResolvedLink>;
  readonly inFlight: Set<string>;
  readonly controllers: Set<AbortController>;
}

function createStore(context: UiComponentContext, batchOperation: string | undefined): ResolveStore {
  return {
    context,
    batchOperation,
    generation: 0,
    settled: new Set(),
    links: new Map(),
    inFlight: new Set(),
    controllers: new Set(),
  };
}

function startResolution(store: ResolveStore, ids: readonly string[], update: (state: ResolutionState) => void) {
  const missing = [...new Set(ids)].filter((id) => !store.settled.has(id) && !store.inFlight.has(id));
  if (!missing.length) return;
  for (const id of missing) store.inFlight.add(id);
  const generation = store.generation;
  const controller = new AbortController();
  store.controllers.add(controller);
  const refresh = () => {
    update({ links: new Map(store.links), loading: store.inFlight.size > 0 });
  };
  refresh();
  const signal = AbortSignal.any([store.context.signal, controller.signal]);
  const options = store.batchOperation ? { batchOperation: store.batchOperation } : {};
  const finish = () => {
    store.controllers.delete(controller);
    if (store.generation !== generation) return;
    for (const id of missing) store.inFlight.delete(id);
    refresh();
  };
  void resolveRelatedLinksDetailed(store.context, missing, signal, options).then((result) => {
    if (store.generation !== generation) return;
    for (const id of result.settled) store.settled.add(id);
    for (const [id, link] of result.links) store.links.set(id, link);
    finish();
  }, finish);
}

type ResolutionState = { readonly links: RelatedLinkMap; readonly loading: boolean };

function useResolvedLinks(context: UiComponentContext, ids: readonly string[], bindings?: RelationsBindings) {
  const batchOperation = bindings?.operations?.nodes;
  const store = useMemo(() => createStore(context, batchOperation), [context, batchOperation]);
  const [state, setState] = useState<{ store: ResolveStore; value: ResolutionState }>();
  const key = ids.join("\0");
  useEffect(() => {
    return () => {
      store.generation++;
      for (const controller of store.controllers) controller.abort();
      store.controllers.clear();
      store.inFlight.clear();
    };
  }, [store]);
  useEffect(() => {
    startResolution(store, key ? key.split("\0") : [], (value) => {
      setState({ store, value });
    });
  }, [store, key]);
  return state?.store === store ? state.value : { links: new Map(), loading: ids.length > 0 };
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

const EMPTY_EDGES: readonly EdgeRecord[] = [];
function useEdgeGroups(edges: readonly EdgeRecord[] = EMPTY_EDGES) {
  const groups = useMemo(() => groupEdgesByType(edges), [edges]);
  const [visibleLimits, setLimits] = useState<Readonly<Record<string, number>>>({});
  const onShowMore = useCallback((type: string) => {
    setLimits((prev) => ({ ...prev, [type]: (prev[type] ?? GROUP_PAGE_SIZE) + GROUP_PAGE_SIZE }));
  }, []);
  const unresolved = useMemo(() => visibleUnresolvedIds(groups, visibleLimits), [groups, visibleLimits]);
  return { groups, totalEdges: edges.length, visibleLimits, onShowMore, unresolved };
}

export function EdgeRelationLists(p: EdgeListsProps): ReactElement | null {
  const { unresolved: outIds, ...out } = useEdgeGroups(p.outgoingEdges);
  const { unresolved: inIds, ...incoming } = useEdgeGroups(p.incomingEdges);
  const unresolved = useMemo(() => [...outIds, ...inIds], [outIds, inIds]);
  const sources = useMemo(() => relationSources(p.context.operations), [p.context.operations]);
  const { links, loading } = useResolvedLinks(p.context, unresolved, p.bindings ?? p.context.props?.relations);
  if (p.hideEmpty && !out.totalEdges && !incoming.totalEdges) return null;
  const shared = sharedCardProps(p, links, loading, sources);
  return (
    <div className="flex flex-col gap-3">
      <EdgeListCard {...shared} direction="forward" title={p.outgoingTitle ?? t("outgoing-links")} {...out} />
      <EdgeListCard {...shared} direction="inverse" title={p.incomingTitle ?? t("incoming-links")} {...incoming} />
    </div>
  );
}
