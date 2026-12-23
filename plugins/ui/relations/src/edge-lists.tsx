import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import {
  readPresentation,
  edgeLabel,
  relationSources,
  t,
  type RelationDirection,
  type RelationPresentation,
  type RelationSourceMap,
} from "./messages.ts";
import { resolveRelatedLinks, type RelatedLinkMap, type ResolvedLink } from "./resolve-links.ts";

export interface EdgeRecord {
  readonly id: string;
  readonly relationType: string;
  readonly targetId: string;
  readonly targetTitle?: string;
  readonly targetHref?: string;
  readonly targetOwner?: string;
  readonly fromId?: string;
  readonly toId?: string;
  readonly note?: string;
  readonly evidence?: string;
}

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

function TargetDisplay(p: { readonly link: ResolvedLink | undefined; readonly targetId: string; readonly loading: boolean }): ReactElement {
  if (p.link) {
    return (
      <a href={p.link.href} className="break-words text-ink underline underline-offset-2">
        {p.link.title}
      </a>
    );
  }
  if (p.loading) return <span className="text-muted">{t("related-loading")}</span>;
  return (
    <span className="text-muted" title={p.targetId} data-target-id={p.targetId}>
      {t("related-unavailable")}
    </span>
  );
}

interface CardProps {
  readonly context: UiComponentContext;
  readonly owner?: string;
  readonly title: string;
  readonly edges: readonly EdgeRecord[];
  readonly links: RelatedLinkMap;
  readonly loading: boolean;
  readonly hideEmpty: boolean;
  readonly canUnlink: boolean;
  readonly onUnlink?: (edge: EdgeRecord) => void;
  readonly unlinkLabel: string;
  readonly direction: RelationDirection;
  readonly sources: RelationSourceMap;
  readonly preset?: RelationPresentation | undefined;
}

function edgeLink(edge: EdgeRecord, links: RelatedLinkMap): ResolvedLink | undefined {
  return edge.targetHref
    ? { href: edge.targetHref, title: edge.targetTitle ?? edge.targetId, owner: edge.targetOwner ?? "" }
    : links.get(edge.targetId);
}

function EdgeListCard(p: CardProps): ReactElement | null {
  if (p.hideEmpty && !p.edges.length) return null;
  const [Card, Badge, Button] = [
    p.context.component("ui.card"),
    p.context.component<UiBadgeProps>("ui.badge"),
    p.context.component<UiButtonProps>("ui.button"),
  ];
  const list = (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">
      {p.edges.map((edge) => {
        const link = edgeLink(edge, p.links);
        const detail = edge.note ?? edge.evidence;
        return (
          <li key={edge.id} className="flex flex-wrap items-center gap-2">
            <Badge>{edgeLabel(edge.relationType, p, link?.owner || undefined)}</Badge>
            <TargetDisplay link={link} targetId={edge.targetId} loading={p.loading} />
            {detail ? <span className="text-muted">{`— ${detail}`}</span> : null}
            {p.canUnlink && p.onUnlink ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => p.onUnlink?.(edge)}>
                {p.unlinkLabel}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
  return <Card title={p.title} content={p.edges.length ? list : <p className="m-0 text-small text-muted">{t("no-links")}</p>} />;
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
