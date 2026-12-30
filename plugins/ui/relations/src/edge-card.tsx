import { recordTitle } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiChoiceMenuProps, UiComponentContext } from "@madarch/contract-ui";
import { edgeLabel, t, type RelationDirection, type RelationPresentation, type RelationSourceMap } from "./messages.ts";
import type { RelatedLinkMap, ResolvedLink } from "./resolve-links.ts";

export const GROUP_PAGE_SIZE = 20;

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

export interface EdgeGroup {
  readonly relationType: string;
  readonly edges: readonly EdgeRecord[];
}

export function groupEdgesByType(edges: readonly EdgeRecord[]): readonly EdgeGroup[] {
  const groups = new Map<string, { seen: Set<string>; items: EdgeRecord[] }>();
  for (const edge of edges) {
    let bucket = groups.get(edge.relationType);
    if (!bucket) {
      bucket = { seen: new Set(), items: [] };
      groups.set(edge.relationType, bucket);
    }
    const dedupeKey = `${edge.targetId}\0${edge.note ?? ""}\0${edge.evidence ?? ""}`;
    if (bucket.seen.has(dedupeKey)) continue;
    bucket.seen.add(dedupeKey);
    bucket.items.push(edge);
  }
  return [...groups.entries()].map(([relationType, { items }]) => ({ relationType, edges: items }));
}

interface CardProps {
  readonly context: UiComponentContext;
  readonly owner?: string;
  readonly title: string;
  readonly groups: readonly EdgeGroup[];
  readonly totalEdges: number;
  readonly visibleLimits: Readonly<Record<string, number>>;
  readonly onShowMore: (relationType: string) => void;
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
  const resolved = links.get(edge.targetId);
  return edge.targetHref
    ? {
        href: edge.targetHref,
        title: recordTitle(edge.targetOwner ?? "ui.relations", edge.targetTitle ?? resolved?.title, edge.targetId),
        owner: edge.targetOwner ?? resolved?.owner ?? "",
      }
    : resolved;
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

function EdgeGroupRows({ p, group }: { readonly p: CardProps; readonly group: EdgeGroup }) {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const limit = p.visibleLimits[group.relationType] ?? GROUP_PAGE_SIZE;
  const visible = group.edges.slice(0, limit);
  const remaining = group.edges.length - visible.length;
  const firstLink = visible[0] ? edgeLink(visible[0], p.links) : undefined;
  const label = edgeLabel(group.relationType, p, firstLink?.owner || undefined);
  return (
    <div key={group.relationType} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 text-small">
        <Badge>{label}</Badge>
        <span className="text-muted">{group.edges.length}</span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-small">
        {visible.map((edge) => (
          <EdgeListRow key={edge.id} card={p} edge={edge} />
        ))}
      </ul>
      {remaining > 0 ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              p.onShowMore(group.relationType);
            }}
          >
            {`${t("show-more")} (${String(Math.min(remaining, GROUP_PAGE_SIZE))} / ${String(remaining)})`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function EdgeListCard(p: CardProps): ReactElement | null {
  if (p.hideEmpty && !p.totalEdges) return null;
  const Card = p.context.component("ui.card");
  const content = (
    <div className="flex flex-col gap-3">
      {p.groups.map((group) => {
        return <EdgeGroupRows key={group.relationType} p={p} group={group} />;
      })}
    </div>
  );
  return (
    <Card
      title={p.title}
      content={p.totalEdges ? content : <p className="m-0 text-small text-muted">{t("no-links")}</p>}
    />
  );
}
