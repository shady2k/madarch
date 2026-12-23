import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { EdgeListCard, type EdgeRecord } from "./edge-card.tsx";
import { readPresentation, relationSources, t, type RelationSourceMap } from "./messages.ts";
import { resolveRelatedLinks, type RelatedLinkMap } from "./resolve-links.ts";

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

function useResolvedLinks(context: UiComponentContext, ids: readonly string[]) {
  const [state, setState] = useState<{ readonly links: RelatedLinkMap; readonly loading: boolean }>(() => ({
    links: new Map(),
    loading: ids.length > 0,
  }));
  const key = ids.join("\0");
  useEffect(() => {
    if (!ids.length) {
      setState({ links: new Map(), loading: false });
      return;
    }
    const { controller, cleanup } = linkAbortController(context.signal);
    setState({ links: new Map(), loading: true });
    void resolveRelatedLinks(context, ids, controller.signal).then((links) => {
      if (!controller.signal.aborted) setState({ links, loading: false });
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
  const unresolved = useMemo(
    () => [...outgoing, ...incoming].filter((edge) => !edge.targetHref).map((edge) => edge.targetId),
    [outgoing, incoming],
  );
  const sources = useMemo(() => relationSources(p.context.operations), [p.context.operations]);
  const { links, loading } = useResolvedLinks(p.context, unresolved);
  if (p.hideEmpty && !outgoing.length && !incoming.length) return null;
  const shared = sharedCardProps(p, links, loading, sources);
  return (
    <div className="flex flex-col gap-3">
      <EdgeListCard {...shared} direction="forward" title={p.outgoingTitle ?? t("outgoing-links")} edges={outgoing} />
      <EdgeListCard {...shared} direction="inverse" title={p.incomingTitle ?? t("incoming-links")} edges={incoming} />
    </div>
  );
}
