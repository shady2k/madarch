import { recordTitle } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiBadgeProps, UiChoiceMenuProps, UiComponentContext } from "@madarch/contract-ui";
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
    ? {
        href: edge.targetHref,
        title: recordTitle(edge.targetOwner ?? "ui.relations", edge.targetTitle, edge.targetId),
        owner: edge.targetOwner ?? "",
      }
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
    <span className="text-muted" data-target-id={p.targetId}>
      {t("related-unavailable")}
    </span>
  );
}

function UnlinkMenu({
  context,
  label,
  onUnlink,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly onUnlink: () => void;
}): ReactElement | null {
  if (context.hasReactComponent?.("ui.choice-menu") === false) return null;
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <ChoiceMenu
      label={label}
      value=""
      compactIcon="more-horizontal"
      options={[{ value: "unlink", label }]}
      onChange={(value) => {
        if (value === "unlink") onUnlink();
      }}
    />
  );
}

function EdgeListRow({ card, edge }: { readonly card: CardProps; readonly edge: EdgeRecord }): ReactElement {
  const Badge = card.context.component<UiBadgeProps>("ui.badge");
  const link = edgeLink(edge, card.links);
  const detail = edge.note ?? edge.evidence;
  return (
    <li className="flex flex-wrap items-center gap-2">
      <Badge>{edgeLabel(edge.relationType, card, link?.owner || undefined)}</Badge>
      <TargetDisplay link={link} targetId={edge.targetId} loading={card.loading} />
      {detail ? <span className="text-muted">{`— ${detail}`}</span> : null}
      {card.canUnlink && card.onUnlink ? (
        <UnlinkMenu
          context={card.context}
          label={card.unlinkLabel}
          onUnlink={() => {
            card.onUnlink?.(edge);
          }}
        />
      ) : null}
    </li>
  );
}

export function EdgeListCard(p: CardProps): ReactElement | null {
  if (p.hideEmpty && !p.edges.length) return null;
  const Card = p.context.component("ui.card");
  const list = (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">
      {p.edges.map((edge) => (
        <EdgeListRow key={edge.id} card={p} edge={edge} />
      ))}
    </ul>
  );
  return (
    <Card
      title={p.title}
      content={p.edges.length ? list : <p className="m-0 text-small text-muted">{t("no-links")}</p>}
    />
  );
}
