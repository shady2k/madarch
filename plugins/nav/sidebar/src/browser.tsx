import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import {
  hashHref,
  facetForGroup,
  type UiFacet,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type UiSidebarProps,
} from "@madarch/contract-ui";
import { GroupToggle, navLinkProps, PageLinks } from "./nav-controls.tsx";
import { groupBySpace, useSectionCounts, type SpaceGroup, type SpaceItem } from "./spaces.ts";

const NAV_ACTIVE =
  "nav-link nav-current my-px flex w-full items-center gap-2.5 border-0 !rounded-[var(--radius-row)] bg-[var(--surface-active)] !px-[10px] !py-[7px] text-small !font-[550] !text-ink no-underline";
const NAV_IDLE =
  "nav-link my-px flex w-full items-center gap-2.5 border-0 !rounded-[var(--radius-row)] !px-[10px] !py-[7px] text-small !font-normal text-secondary no-underline";
const TOP_CLASS = "nav-top-group flex shrink-0 flex-col gap-1 border-b border-line pb-2";
const SCROLL_CLASS =
  "nav-scroll-groups flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain pb-2 pt-1 [scrollbar-gutter:stable]";

function SpaceSectionRow({
  context,
  item,
  total,
  facet,
  current,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly item: SpaceItem;
  readonly total?: number;
  readonly facet: UiFacet | undefined;
  readonly current: boolean;
  readonly onNavigate?: () => void;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <li>
      <Button
        {...navLinkProps(hashHref("collection", item.name), current, current ? NAV_ACTIVE : NAV_IDLE, onNavigate)}
      >
        <Icon name="file-text" size={16} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {total !== undefined ? (
          <Badge variant="outline" className="nav-count" data-facet={facet}>
            {String(total)}
          </Badge>
        ) : null}
      </Button>
    </li>
  );
}

interface SectionProps {
  readonly context: UiComponentContext;
  readonly group: SpaceGroup;
  readonly counts: ReadonlyMap<string, number>;
  readonly activeOp?: string;
  readonly onNavigate?: () => void;
}

function SpaceSection({ context, group, counts, activeOp, onNavigate }: SectionProps): ReactElement {
  const [open, setOpen] = useState(true);
  const facet = facetForGroup(group.id.toLowerCase());
  return (
    <section data-space={group.key} className="mb-1 space-y-0.5">
      <GroupToggle
        context={context}
        label={group.label}
        open={open}
        onToggle={() => {
          setOpen(!open);
        }}
      />
      <ul hidden={!open} className="m-0 list-none pl-5">
        {group.items.map((item) => {
          const total = counts.get(item.name);
          return (
            <SpaceSectionRow
              key={item.name}
              context={context}
              item={item}
              facet={facet}
              current={activeOp === item.name}
              {...(total !== undefined ? { total } : {})}
              {...(onNavigate ? { onNavigate } : {})}
            />
          );
        })}
      </ul>
    </section>
  );
}

function HomeLink({
  context,
  isHome,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly isHome: boolean;
  readonly onNavigate?: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button {...navLinkProps("#", isHome, isHome ? NAV_ACTIVE : NAV_IDLE, onNavigate)}>
      <Icon name="home" size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate">{t("home")}</span>
    </Button>
  );
}

function routeInfo(routeParts: readonly string[]) {
  const isHome = routeParts.length === 0 || routeParts[0] === "";
  const activeOp = routeParts[0] === "collection" ? routeParts[1] : undefined;
  return { isHome, activeOp };
}

function visibleGroups(groups: readonly SpaceGroup[], selected: unknown): readonly SpaceGroup[] {
  if (typeof selected !== "string" || !selected) return groups;
  const exact = groups.filter((group) => group.key === selected);
  if (exact.length) return exact;
  const bySpace = groups.flatMap((group) => {
    const items = group.items.filter((item) => item.space === selected);
    return items.length ? [{ ...group, items }] : [];
  });
  return bySpace.length ? bySpace : groups.filter((group) => group.kind === "area" && group.id === selected);
}

function sidebarExtras(raw: UiSidebarProps, activeOp?: string) {
  return {
    navExtra: { ...(activeOp ? { activeOp } : {}), ...(raw.onNavigate ? { onNavigate: raw.onNavigate } : {}) },
    pageLinksExtra: raw.activePage ? { activePage: raw.activePage } : {},
  };
}

export default function SidebarNavigation({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const groups = useMemo(() => groupBySpace(context.operations), [context.operations]);
  const counts = useSectionCounts(context, groups);
  const route = raw.route ?? context.route ?? [];
  const { isHome, activeOp } = routeInfo(route);
  const visible = visibleGroups(groups, raw.selectedSpace);
  const { navExtra, pageLinksExtra } = sidebarExtras(raw, activeOp);

  return (
    <div className="ui-sidebar flex h-full min-h-0 flex-col gap-1 overflow-hidden">
      <div className={TOP_CLASS} data-section="top">
        <HomeLink context={context} isHome={isHome} {...(raw.onNavigate ? { onNavigate: raw.onNavigate } : {})} />
        <PageLinks
          context={context}
          section="top"
          route={route}
          counts={counts}
          onNavigate={raw.onNavigate}
          {...pageLinksExtra}
        />
      </div>
      <div className={SCROLL_CLASS} data-section="groups">
        {visible.map((group) => (
          <SpaceSection key={group.key} context={context} group={group} counts={counts} {...navExtra} />
        ))}
      </div>
      <PageLinks context={context} section="bottom" route={route} onNavigate={raw.onNavigate} {...pageLinksExtra} />
    </div>
  );
}
