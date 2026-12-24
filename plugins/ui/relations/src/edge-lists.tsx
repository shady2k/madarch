import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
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
  const [state, setState] = useState<{ readonly links: RelatedLinkMap; readonly key: string }>();
  const key = ids.join("\0");
  useEffect(() => {
    if (!ids.length) return;
    const { controller, cleanup } = linkAbortController(context.signal);
    void resolveRelatedLinks(context, ids, controller.signal).then((links) => {
      if (!controller.signal.aborted) setState({ links, key });
    });
    return cleanup;
  }, [context, key]);
  return state?.key === key ? { links: state.links, loading: false } : { links: new Map(), loading: ids.length > 0 };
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

const PAGE_SIZE = 20;

function EdgePageControls({
  context,
  current,
  last,
  select,
}: {
  readonly context: UiComponentContext;
  readonly current: number;
  readonly last: number;
  readonly select: (page: number) => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={current === 0}
        onClick={() => {
          select(current - 1);
        }}
      >
        {t("previous-page")}
      </Button>
      <span>
        {current + 1} / {last + 1}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={current === last}
        onClick={() => {
          select(current + 1);
        }}
      >
        {t("next-page")}
      </Button>
    </div>
  );
}

function EdgeDirection(
  p: EdgeListsProps & {
    readonly edges: readonly EdgeRecord[];
    readonly title: string;
    readonly direction: "forward" | "inverse";
    readonly sources: RelationSourceMap;
  },
): ReactElement | null {
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(p.edges.length / PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  const edges = useMemo(() => p.edges.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE), [p.edges, current]);
  const unresolved = useMemo(() => edges.filter((edge) => !edge.targetHref).map((edge) => edge.targetId), [edges]);
  const { links, loading } = useResolvedLinks(p.context, unresolved);
  if (p.hideEmpty && !p.edges.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <EdgeListCard
        {...sharedCardProps(p, links, loading, p.sources)}
        direction={p.direction}
        title={p.title}
        edges={edges}
      />
      {last > 0 ? <EdgePageControls context={p.context} current={current} last={last} select={setPage} /> : null}
    </div>
  );
}

export function EdgeRelationLists(p: EdgeListsProps): ReactElement | null {
  const [outgoing, incoming] = [p.outgoingEdges ?? [], p.incomingEdges ?? []];
  const sources = useMemo(() => relationSources(p.context.operations), [p.context.operations]);
  if (p.hideEmpty && !outgoing.length && !incoming.length) return null;
  return (
    <div className="flex flex-col gap-3">
      <EdgeDirection
        {...p}
        sources={sources}
        direction="forward"
        title={p.outgoingTitle ?? t("outgoing-links")}
        edges={outgoing}
      />
      <EdgeDirection
        {...p}
        sources={sources}
        direction="inverse"
        title={p.incomingTitle ?? t("incoming-links")}
        edges={incoming}
      />
    </div>
  );
}
