import { pinKey, usePins } from "./pins.ts";
import { messages } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import {
  hashHref,
  DEFAULT_COLLECTION_VIEW,
  navigationViewHref,
  navigationViewLabel,
  readNavigationViews,
  targetHref,
  facetForGroup,
  type UiFacet,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type UiSidebarProps,
  type WorkspaceNavigationView,
} from "@madarch/contract-ui";
import { GroupToggle, navLinkProps, PageLinks } from "./nav-controls.tsx";
import { readSidebarConfig } from "./areas.ts";
import { groupBySpace, useQueryHrefs, useSectionCounts, type SpaceGroup, type SpaceItem } from "./spaces.ts";

const NAV_ACTIVE = "nav-link nav-current my-px";
const NAV_IDLE = "nav-link my-px";
const TOP_CLASS = "nav-top-group flex shrink-0 flex-col gap-1 border-b border-line pb-2";
const SCROLL_CLASS =
  "nav-scroll-groups flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain pb-2 pt-1 [scrollbar-gutter:stable]";

function SpaceSectionRow(p: {
  readonly context: UiComponentContext;
  readonly item: SpaceItem;
  readonly href: string;
  readonly total?: number;
  readonly facet: UiFacet | undefined;
  readonly current: boolean;
  readonly onNavigate?: () => void;
}): ReactElement {
  const [Badge, Button, Icon] = [
    p.context.component<UiBadgeProps>("ui.badge"),
    p.context.component<UiButtonProps>("ui.button"),
    p.context.component<UiIconProps>("ui.icon"),
  ];
  return (
    <li>
      <Button {...navLinkProps(p.href, p.current, "sm", p.current ? NAV_ACTIVE : NAV_IDLE, p.onNavigate)}>
        <Icon name="file-text" size={16} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate">{p.item.label}</span>
        {p.total !== undefined ? (
          <Badge variant={p.facet ?? "outline"} className="nav-count">
            {String(p.total)}
          </Badge>
        ) : null}
      </Button>
    </li>
  );
}

interface SectionProps {
  readonly context: UiComponentContext;
  readonly group: Omit<SpaceGroup, "items"> & { readonly items: readonly RoutedItem[] };
  readonly counts: ReadonlyMap<string, number>;
  readonly activeHref?: string;
  readonly onNavigate?: () => void;
}

function SpaceSection({ context, group, counts, activeHref, onNavigate }: SectionProps): ReactElement {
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
          const { href } = item;
          return (
            <SpaceSectionRow
              key={pinKey({ operation: item.name, view: item.view })}
              context={context}
              item={item}
              href={href}
              facet={facet}
              current={Boolean(activeHref && href === activeHref)}
              {...(total !== undefined && total > 0 ? { total } : {})}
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
    <Button {...navLinkProps("#", isHome, "sm", isHome ? NAV_ACTIVE : NAV_IDLE, onNavigate)}>
      <Icon name="home" size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate">{t("home")}</span>
    </Button>
  );
}

function routeInfo(routeParts: readonly string[]) {
  const isHome = routeParts.length === 0 || routeParts[0] === "";
  const activeHref = routeParts[0] === "object" && routeParts.length === 3 ? hashHref(...routeParts) : undefined;
  return { isHome, activeHref };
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

function sidebarExtras(raw: UiSidebarProps, activeHref?: string) {
  return {
    navExtra: { ...(activeHref ? { activeHref } : {}), ...(raw.onNavigate ? { onNavigate: raw.onNavigate } : {}) },
    pageLinksExtra: raw.activePage ? { activePage: raw.activePage } : {},
  };
}

type RoutedItem = SpaceItem & { readonly view: string; readonly href: string };

function routedGroups(
  groups: readonly SpaceGroup[],
  counts: ReadonlyMap<string, number>,
  pins: ReadonlySet<string>,
  queryHrefs: ReadonlyMap<string, string>,
  views: ReturnType<typeof readNavigationViews>,
  shared: readonly WorkspaceNavigationView[] | undefined,
  translate: (key: string) => string,
) {
  const order = new Map(shared?.map((item, index) => [pinKey(item), index]));
  return groups.flatMap((group) => {
    const items = group.items.flatMap((item): RoutedItem[] => {
      const base = queryHrefs.get(item.name);
      if (!base) return [];
      const declared = views.get(item.name) ?? [];
      const variants = new Map([
        [DEFAULT_COLLECTION_VIEW, item.label],
        ...declared.map(({ key, labelKey }) => [key, translate(labelKey)] as const),
      ]);
      return [...variants].flatMap(([view, label]) => {
        const key = pinKey({ operation: item.name, view });
        const common = shared ? order.has(key) : view === DEFAULT_COLLECTION_VIEW;
        const href = navigationViewHref(base, view);
        return href && (pins.has(key) || (common && (counts.get(item.name) ?? 0) > 0))
          ? [{ ...item, label, view, href }]
          : [];
      });
    });
    const rank = (item: RoutedItem) => order.get(pinKey({ operation: item.name, view: item.view })) ?? Infinity;
    return items.length ? [{ ...group, items: items.sort((a, b) => rank(a) - rank(b)) }] : [];
  });
}

function useSidebarViews(
  context: UiComponentContext,
  groups: readonly SpaceGroup[],
  counts: ReadonlyMap<string, number>,
  queryHrefs: ReadonlyMap<string, string>,
) {
  const shared = context.navigation?.navigation;
  const waiting = !context.navigation && context.operations.some(({ name }) => name === "workspace.navigation");
  const pins = usePins(context.navigation);
  const views = useMemo(() => readNavigationViews(context.pages), [context.pages]);
  const translate = (key: string) => {
    const presentation = navigationViewLabel(context.pages, key);
    return presentation ? messages(presentation.namespace, presentation.locales)(key) : key;
  };
  const visible = waiting ? [] : routedGroups(groups, counts, pins, queryHrefs, views, shared?.views, translate);
  return { visible, showHome: !shared || shared.pages.includes("home") };
}

function useSidebarModel(context: UiComponentContext, raw: UiSidebarProps) {
  const sidebarConfig = useMemo(() => readSidebarConfig(context.pages), [context.pages]);
  const groups = useMemo(() => groupBySpace(context.operations, sidebarConfig), [context.operations, sidebarConfig]);
  const counts = useSectionCounts(context, groups, sidebarConfig);
  const queryHrefs = useQueryHrefs(context);
  const route = raw.route ?? context.route ?? [];
  const { isHome, activeHref: routeHref } = routeInfo(route);
  const target = context.activeTarget;
  const activeHref = target?.kind === "object" ? targetHref(target) : routeHref;
  const { visible, showHome } = useSidebarViews(context, visibleGroups(groups, raw.selectedSpace), counts, queryHrefs);
  return { route, isHome, activeHref, pageCountOps: sidebarConfig.pageCountOps, counts, visible, showHome };
}

export default function SidebarNavigation({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const { route, isHome, activeHref, pageCountOps, counts, visible, showHome } = useSidebarModel(context, raw);
  const { navExtra, pageLinksExtra } = sidebarExtras(raw, activeHref);
  const navProp = raw.onNavigate ? { onNavigate: raw.onNavigate } : {};
  return (
    <div className="ui-sidebar flex h-full min-h-0 flex-col gap-1 overflow-hidden">
      <div className={TOP_CLASS} data-section="top">
        {showHome ? <HomeLink context={context} isHome={isHome} {...navProp} /> : null}
        <PageLinks
          context={context}
          section="top"
          route={route}
          counts={counts}
          pageCountOps={pageCountOps}
          onNavigate={raw.onNavigate}
          {...pageLinksExtra}
        />
      </div>
      <div className={SCROLL_CLASS} data-section="groups">
        {visible.map((g) => (
          <SpaceSection key={g.key} context={context} group={g} counts={counts} {...navExtra} />
        ))}
      </div>
      <PageLinks context={context} section="bottom" route={route} onNavigate={raw.onNavigate} {...pageLinksExtra} />
    </div>
  );
}
