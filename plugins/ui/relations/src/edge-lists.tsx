import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { EdgeListCard, GROUP_PAGE_SIZE, groupEdgesByType, type EdgeGroup, type EdgeRecord } from "./edge-card.tsx";
import { readPresentation, relationSources, t, type RelationSourceMap } from "./messages.ts";
import { resolveRelatedLinks, type RelatedLinkMap, type ResolvedLink } from "./resolve-links.ts";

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
}

function linkAbortController(parent: AbortSignal) {
  const controller = new AbortController();
  const onAbort = () => {
    controller.abort(parent.reason);
  };
  if (parent.aborted) controller.abort(parent.reason);
  else parent.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    cleanup: () => {
      parent.removeEventListener("abort", onAbort);
      controller.abort();
    },
  };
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

function useResolvedLinks(context: UiComponentContext, ids: readonly string[]) {
  const cacheRef = useRef<Map<string, ResolvedLink>>(new Map());
  const requestedRef = useRef<Set<string>>(new Set());
  const opsRef = useRef(context.operations);
  if (opsRef.current !== context.operations) {
    opsRef.current = context.operations;
    cacheRef.current = new Map();
    requestedRef.current = new Set();
  }
  const [state, setState] = useState<{ readonly links: RelatedLinkMap; readonly loading: boolean }>(() => ({
    links: new Map(),
    loading: ids.length > 0,
  }));
  const missing = useMemo(() => {
    const uniq = new Set<string>();
    for (const id of ids) {
      if (!cacheRef.current.has(id) && !requestedRef.current.has(id)) uniq.add(id);
    }
    return [...uniq];
  }, [ids]);
  const key = missing.join("\0");
  useEffect(() => {
    if (!missing.length) {
      setState((prev) => (prev.loading ? { links: new Map(cacheRef.current), loading: false } : prev));
      return;
    }
    for (const id of missing) requestedRef.current.add(id);
    const { controller, cleanup } = linkAbortController(context.signal);
    setState({ links: new Map(cacheRef.current), loading: true });
    void resolveRelatedLinks(context, missing, controller.signal).then((fetched) => {
      if (controller.signal.aborted) {
        for (const id of missing) requestedRef.current.delete(id);
        return;
      }
      for (const [id, link] of fetched) cacheRef.current.set(id, link);
      setState({ links: new Map(cacheRef.current), loading: false });
    });
    return cleanup;
  }, [context, key]);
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
  const { links, loading } = useResolvedLinks(p.context, unresolved);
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
