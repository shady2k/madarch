import { t } from "./messages.ts";
import { useMemo, type ReactElement } from "react";
import {
  hashHref,
  type UiBadgeProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type UiSidebarProps,
} from "@madarch/contract-ui";
import { ListItem, PlainList, SmallTitle, Stack, TextLink } from "@madarch/ui-primitives";
import { groupBySpace, useSectionCounts, type SpaceGroup, type SpaceItem } from "./spaces.ts";

const NAV_ACTIVE =
  "nav-link nav-current my-px flex items-center gap-2.5 rounded-[var(--radius-row)] bg-[var(--surface-active)] px-[10px] py-[7px] text-small font-[550] text-ink no-underline";
const NAV_IDLE =
  "nav-link my-px flex items-center gap-2.5 rounded-[var(--radius-row)] px-[10px] py-[7px] text-small text-secondary no-underline transition-colors duration-150 hover:bg-[var(--surface-hover)] hover:text-ink";

function SpaceSectionRow({
  context,
  item,
  total,
  current,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly item: SpaceItem;
  readonly total?: number;
  readonly current: boolean;
  readonly onNavigate?: () => void;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <ListItem>
      <TextLink
        href={hashHref("collection", item.name)}
        aria-current={current ? "page" : undefined}
        onClick={onNavigate}
        className={current ? NAV_ACTIVE : NAV_IDLE}
      >
        <Icon name="file-text" size={16} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {total !== undefined ? <Badge variant="outline">{String(total)}</Badge> : null}
      </TextLink>
    </ListItem>
  );
}

function SpaceSection({
  context,
  group,
  counts,
  activeOp,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly group: SpaceGroup;
  readonly counts: ReadonlyMap<string, number>;
  readonly activeOp?: string;
  readonly onNavigate?: () => void;
}): ReactElement {
  return (
    <section data-space={group.space} className="mb-1 space-y-0.5">
      <SmallTitle className="mb-1 mt-3 px-2 font-mono text-[12px] uppercase tracking-[0.08em] text-muted">
        {group.space}
      </SmallTitle>
      <PlainList>
        {group.items.map((item) => {
          const total = counts.get(item.name);
          return (
            <SpaceSectionRow
              key={item.name}
              context={context}
              item={item}
              current={activeOp === item.name}
              {...(total !== undefined ? { total } : {})}
              {...(onNavigate ? { onNavigate } : {})}
            />
          );
        })}
      </PlainList>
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
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <TextLink
      href="#"
      aria-current={isHome ? "page" : undefined}
      onClick={onNavigate}
      className={isHome ? NAV_ACTIVE : NAV_IDLE}
    >
      <Icon name="home" size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate">{t("home")}</span>
    </TextLink>
  );
}

function routeInfo(routeParts: readonly string[]) {
  const isHome = routeParts.length === 0 || routeParts[0] === "";
  const activeOp = routeParts[0] === "collection" ? routeParts[1] : undefined;
  return { isHome, activeOp };
}

function visibleGroups(groups: readonly SpaceGroup[], selected: unknown): readonly SpaceGroup[] {
  return typeof selected === "string" && selected ? groups.filter((g) => g.space === selected) : groups;
}

export default function SidebarNavigation({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const groups = useMemo(() => groupBySpace(context.operations), [context.operations]);
  const counts = useSectionCounts(context, groups);
  const { isHome, activeOp } = routeInfo(raw.route ?? context.route ?? []);
  const visible = visibleGroups(groups, raw.selectedSpace);
  const navExtra = {
    ...(activeOp ? { activeOp } : {}),
    ...(raw.onNavigate ? { onNavigate: raw.onNavigate } : {}),
  };

  return (
    <Stack gap={1} className="ui-sidebar">
      <HomeLink context={context} isHome={isHome} {...(raw.onNavigate ? { onNavigate: raw.onNavigate } : {})} />
      {visible.map((group) => (
        <SpaceSection key={group.space} context={context} group={group} counts={counts} {...navExtra} />
      ))}
    </Stack>
  );
}
