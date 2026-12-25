import { usePins } from "./pins.ts";
import { messages } from "@madarch/contract-i18n";
import { useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  SIDEBAR_CLASSES,
  DEFAULT_COLLECTION_VIEW,
  navigationViewHref,
  navigationViewKey,
  navigationViewLabel,
  readNavigationViews,
  resolveNavigationViews,
  targetHref,
  facetForGroup,
  readerRole,
  resolveRole,
  type UiFacet,
  type UiComponentContext,
  type UiProjectNavigationProps,
  type UiReactComponentProps,
  type UiReaderRoleState,
  type UiSidebarProps,
  type UiWorkspaceNavigationViewOption,
  type WorkspaceNavigation,
} from "@madarch/contract-ui";
import { GroupToggle, hasPageLinks, NavigationLink, PageLinks } from "./nav-controls.tsx";
import { readSidebarConfig } from "./areas.ts";
import { groupBySpace, useQueryHrefs, useSectionCounts, type SpaceGroup, type SpaceItem } from "./spaces.ts";

const defaultRoleState = (): UiReaderRoleState => ({ role: null, chosen: true });

function SpaceSectionRow(p: {
  readonly context: UiComponentContext;
  readonly item: SpaceItem;
  readonly href: string;
  readonly total?: number;
  readonly facet: UiFacet | undefined;
  readonly current: boolean;
  readonly onNavigate?: () => void;
}): ReactElement {
  return (
    <li>
      <NavigationLink
        context={p.context}
        href={p.href}
        text={p.item.label}
        icon="file-text"
        iconTone="muted"
        depth={1}
        size="sm"
        active={p.current}
        {...(p.total !== undefined ? { count: p.total, ...(p.facet !== undefined ? { facet: p.facet } : {}) } : {})}
        {...(p.onNavigate !== undefined ? { onNavigate: p.onNavigate } : {})}
      />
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
      <ul hidden={!open} className="m-0 list-none">
        {group.items.map((item) => {
          const total = counts.get(item.name);
          const { href } = item;
          return (
            <SpaceSectionRow
              key={navigationViewKey({ operation: item.name, view: item.view })}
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

interface ViewCandidate {
  readonly item: SpaceItem;
  readonly base: string;
  readonly view: string;
  readonly label: string;
}

function groupCandidates(
  groups: readonly SpaceGroup[],
  queryHrefs: ReadonlyMap<string, string>,
  views: ReturnType<typeof readNavigationViews>,
  translate: (key: string) => string,
): readonly { readonly group: SpaceGroup; readonly entries: readonly ViewCandidate[] }[] {
  return groups.map((group) => {
    const entries = group.items.flatMap((item): ViewCandidate[] => {
      const base = queryHrefs.get(item.name);
      if (!base) return [];
      const declared = views.get(item.name) ?? [];
      const variants = new Map<string, string>([
        [DEFAULT_COLLECTION_VIEW, item.label],
        ...declared.map(({ key, labelKey }) => [key, translate(labelKey)] as const),
      ]);
      return [...variants].map(([view, label]) => ({ item, base, view, label }));
    });
    return { group, entries };
  });
}

function routedGroups(
  groups: readonly SpaceGroup[],
  counts: ReadonlyMap<string, number>,
  pins: ReadonlySet<string>,
  queryHrefs: ReadonlyMap<string, string>,
  views: ReturnType<typeof readNavigationViews>,
  navigation: WorkspaceNavigation | null,
  translate: (key: string) => string,
) {
  const grouped = groupCandidates(groups, queryHrefs, views, translate);
  const options: UiWorkspaceNavigationViewOption[] = grouped.flatMap(({ entries }) =>
    entries.map(({ item, view, label }) => ({ operation: item.name, view, label })),
  );
  const resolved = resolveNavigationViews(options, {
    navigation,
    pins,
    counts,
  });
  const order = new Map(resolved.map((option, index) => [navigationViewKey(option), index]));
  return grouped.flatMap(({ group, entries }) => {
    const items = entries.flatMap(({ item, base, view, label }): RoutedItem[] => {
      const key = navigationViewKey({ operation: item.name, view });
      if (!order.has(key)) return [];
      const href = navigationViewHref(base, view);
      return href ? [{ ...item, label, view, href }] : [];
    });
    const rank = (item: RoutedItem) =>
      order.get(navigationViewKey({ operation: item.name, view: item.view })) ?? Infinity;
    const sorted = items.sort((left, right) => rank(left) - rank(right));
    return sorted.length ? [{ ...group, items: sorted }] : [];
  });
}

function useSidebarViews(
  context: UiComponentContext,
  groups: readonly SpaceGroup[],
  counts: ReadonlyMap<string, number>,
  queryHrefs: ReadonlyMap<string, string>,
) {
  const navigation = context.navigation?.navigation ?? null;
  const waiting = !context.navigation && context.operations.some(({ name }) => name === "workspace.navigation");
  const pins = usePins(context.navigation);
  const views = useMemo(() => readNavigationViews(context.pages), [context.pages]);
  const translate = (key: string) => {
    const presentation = navigationViewLabel(context.pages, key);
    return presentation ? messages(presentation.namespace, presentation.locales)(key) : key;
  };
  const visible = waiting ? [] : routedGroups(groups, counts, pins, queryHrefs, views, navigation, translate);
  return { visible };
}

function useSidebarModel(context: UiComponentContext, raw: UiSidebarProps) {
  const sidebarConfig = useMemo(() => readSidebarConfig(context.pages), [context.pages]);
  const roleState = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultRoleState);
  const activeRole = context.roles ? resolveRole(context.roles, roleState.role) : undefined;
  const groups = useMemo(
    () => groupBySpace(context.operations, sidebarConfig, activeRole),
    [context.operations, sidebarConfig, activeRole],
  );
  const counts = useSectionCounts(context, groups, sidebarConfig);
  const queryHrefs = useQueryHrefs(context);
  const route = raw.route ?? context.route ?? [];
  const { isHome, activeHref: routeHref } = routeInfo(route);
  const target = context.activeTarget;
  const activeHref = target?.kind === "object" ? targetHref(target) : routeHref;
  const { visible } = useSidebarViews(context, visibleGroups(groups, raw.selectedSpace), counts, queryHrefs);
  return { route, isHome, activeHref, pageCountOps: sidebarConfig.pageCountOps, counts, visible };
}

type SidebarModel = ReturnType<typeof useSidebarModel>;
type SidebarExtras = ReturnType<typeof sidebarExtras>;

function SidebarPageLinks({
  context,
  section,
  model,
  raw,
  wrapSection,
}: {
  readonly context: UiComponentContext;
  readonly section: "top" | "bottom";
  readonly model: SidebarModel;
  readonly raw: UiSidebarProps;
  readonly wrapSection: boolean;
}): ReactElement | null {
  const topProps =
    section === "top" ? { counts: model.counts, pageCountOps: model.pageCountOps, isHome: model.isHome } : {};
  const activePage = raw.activePage;
  return (
    <PageLinks
      context={context}
      section={section}
      route={model.route}
      onNavigate={raw.onNavigate}
      wrapSection={wrapSection}
      {...topProps}
      {...(activePage !== undefined ? { activePage } : {})}
    />
  );
}

function SidebarLegacy({
  context,
  model,
  raw,
  navExtra,
}: {
  readonly context: UiComponentContext;
  readonly model: SidebarModel;
  readonly raw: UiSidebarProps;
  readonly navExtra: SidebarExtras["navExtra"];
}): ReactElement {
  return (
    <div className={SIDEBAR_CLASSES.root}>
      <SidebarPageLinks context={context} section="top" model={model} raw={raw} wrapSection />
      <div className={SIDEBAR_CLASSES.scroll} data-section="groups">
        {model.visible.map((group) => (
          <SpaceSection key={group.key} context={context} group={group} counts={model.counts} {...navExtra} />
        ))}
      </div>
      <SidebarPageLinks context={context} section="bottom" model={model} raw={raw} wrapSection />
    </div>
  );
}

export default function SidebarNavigation({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const model = useSidebarModel(context, raw);
  const extras = sidebarExtras(raw, model.activeHref);
  const ProjectNavigation = context.component<UiProjectNavigationProps>("ui.project-navigation");
  const top = <SidebarPageLinks context={context} section="top" model={model} raw={raw} wrapSection={false} />;
  const groups = model.visible.map((group) => (
    <SpaceSection key={group.key} context={context} group={group} counts={model.counts} {...extras.navExtra} />
  ));
  const bottom = hasPageLinks(context, "bottom") ? (
    <SidebarPageLinks context={context} section="bottom" model={model} raw={raw} wrapSection={false} />
  ) : undefined;
  const navProps = {
    route: model.route,
    top,
    children: groups,
    ...(bottom !== undefined ? { bottom } : {}),
    fallback: () => <SidebarLegacy context={context} model={model} raw={raw} navExtra={extras.navExtra} />,
  } as UiProjectNavigationProps;
  return <ProjectNavigation {...navProps} />;
}
