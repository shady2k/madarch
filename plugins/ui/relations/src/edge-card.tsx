import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiChoiceMenuProps, UiComponentContext } from "@madarch/contract-ui";
import { edgeLabel, t, type RelationDirection, type RelationPresentation, type RelationSourceMap } from "./messages.ts";
import type { RelatedLinkMap, ResolvedLink } from "./resolve-links.ts";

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

function TargetDisplay(p: {
  readonly link: ResolvedLink | undefined;
  readonly targetId: string;
  readonly loading: boolean;
}): ReactElement {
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

export function EdgeListCard(p: CardProps): ReactElement | null {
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
              p.context.hasReactComponent?.("ui.choice-menu") !== false ? (
                (() => {
                  const ChoiceMenu = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
                  return (
                    <ChoiceMenu
                      label={p.unlinkLabel}
                      value=""
                      compactIcon="more-horizontal"
                      options={[{ value: "unlink", label: p.unlinkLabel }]}
                      onChange={(value) => {
                        if (value === "unlink") p.onUnlink?.(edge);
                      }}
                    />
                  );
                })()
              ) : (
                <Button type="button" variant="ghost" size="sm" onClick={() => p.onUnlink?.(edge)}>
                  {p.unlinkLabel}
                </Button>
              )
            ) : null}
          </li>
        );
      })}
    </ul>
  );
  return (
    <Card
      title={p.title}
      content={p.edges.length ? list : <p className="m-0 text-small text-muted">{t("no-links")}</p>}
    />
  );
}
