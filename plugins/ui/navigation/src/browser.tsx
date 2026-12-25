import type { ReactElement, ReactNode } from "react";
import {
  cn,
  hashHref,
  SIDEBAR_CLASSES,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiNavigationDepth,
  type UiNavigationHeadingProps,
  type UiNavigationProps,
  type UiProjectNavigationGroup,
  type UiProjectNavigationItem,
  type UiProjectNavigationProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

type NavigationComponentProps<T> = {
  readonly context: UiComponentContext;
  readonly props?: T;
};

const NAVIGATION_OMIT = [
  "label",
  "text",
  "children",
  "icon",
  "iconTone",
  "href",
  "active",
  "current",
  "empty",
  "depth",
  "count",
  "total",
  "countVariant",
  "facet",
  "pending",
  "trailing",
  "size",
  "variant",
  "target",
  "rel",
  "disabled",
  "disabledReason",
  "fit",
  "onNavigate",
  "onClick",
  "aria-current",
  "className",
] as const;

const BUTTON_KEYS = ["href", "target", "rel", "disabled", "disabledReason", "fit", "icon", "iconTone"] as const;
const HEADING_OMIT = ["label", "children", "action", "level", "className"] as const;
const PROJECT_OMIT = [
  "label",
  "children",
  "top",
  "bottom",
  "scrollClassName",
  "items",
  "groups",
  "route",
  "activeId",
  "onNavigate",
  "className",
] as const;
const ITEM_KEYS = [
  "href",
  "icon",
  "iconTone",
  "empty",
  "depth",
  "count",
  "countVariant",
  "facet",
  "pending",
  "data-testid",
] as const;

function componentProps<T>(context: UiComponentContext, props: T | undefined): T {
  return (props ?? context.props ?? {}) as T;
}

function recordOf(value: object): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function omitKeys(raw: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!keys.includes(key)) out[key] = value;
  }
  return out;
}

function pickDefined(raw: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = raw[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function isAriaCurrent(value: UiNavigationProps["aria-current"]): boolean {
  return value !== undefined && value !== false && value !== "false";
}

function navigationActive(raw: UiNavigationProps): boolean {
  return raw.active ?? raw.current ?? isAriaCurrent(raw["aria-current"]);
}

function navigationDepth(raw: UiNavigationProps): UiNavigationDepth {
  return raw.depth === 1 || raw.depth === 2 ? raw.depth : 0;
}

function depthClass(depth: UiNavigationDepth): string | undefined {
  if (depth === 1) return "pl-[30px]";
  if (depth === 2) return "pl-[42px]";
  return undefined;
}

function navigationText(raw: UiNavigationProps): ReactNode {
  const value = raw.text ?? raw.label ?? raw.children ?? "";
  if (raw.pending === undefined) return value as ReactNode;
  return (
    <>
      {value as ReactNode}
      <span className="ml-1">{raw.pending}</span>
    </>
  );
}

function navigationTrailing(context: UiComponentContext, raw: UiNavigationProps): ReactNode {
  if (raw.trailing !== undefined) return raw.trailing as ReactNode;
  return countBadge(context, raw);
}

function countBadge(
  context: UiComponentContext,
  raw: Pick<UiNavigationProps, "count" | "total" | "countVariant" | "facet">,
): ReactElement | undefined {
  const count = raw.count ?? raw.total;
  if (count === undefined || count === "") return undefined;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const variant = raw.countVariant ?? raw.facet ?? "outline";
  return (
    <Badge variant={variant} className="nav-count">
      {String(count)}
    </Badge>
  );
}

function navigationRest(raw: UiNavigationProps): Record<string, unknown> {
  return omitKeys(recordOf(raw), NAVIGATION_OMIT);
}

function navigationClassName(
  raw: UiNavigationProps,
  active: boolean,
  depth: UiNavigationDepth,
  empty: boolean,
): string {
  const state = active
    ? depth > 0
      ? SIDEBAR_CLASSES.itemActive
      : SIDEBAR_CLASSES.linkActive
    : depth > 0
      ? SIDEBAR_CLASSES.itemIdle
      : SIDEBAR_CLASSES.linkIdle;
  return cn(state, depthClass(depth), empty && "text-muted", raw.className);
}

function navigationClickProps(raw: UiNavigationProps): { readonly onClick?: UiButtonProps["onClick"] } {
  if (raw.onClick !== undefined) return { onClick: raw.onClick };
  if (raw.onNavigate === undefined) return {};
  const onNavigate = raw.onNavigate;
  return {
    onClick: () => {
      onNavigate();
    },
  };
}

function navigationButtonProps(
  raw: UiNavigationProps,
  active: boolean,
  depth: UiNavigationDepth,
  empty: boolean,
  trailing: ReactNode,
): UiButtonProps {
  const record = recordOf(raw);
  const size = raw.size ?? (depth > 0 ? "sm" : "default");
  return {
    ...navigationRest(raw),
    ...pickDefined(record, BUTTON_KEYS),
    variant: raw.variant ?? "nav",
    size,
    className: navigationClassName(raw, active, depth, empty),
    ...(trailing !== undefined ? { trailing } : {}),
    ...(active ? { "aria-current": "page" as const } : {}),
    ...navigationClickProps(raw),
  } as UiButtonProps;
}

function navigationChildren(raw: UiNavigationProps, trailing: ReactNode): ReactNode {
  const content = navigationText(raw);
  if (raw.icon !== undefined || trailing === undefined) return content;
  return (
    <>
      {content}
      {trailing}
    </>
  );
}

function NavigationPlugin({ context, props }: NavigationComponentProps<UiNavigationProps>): ReactElement {
  const raw = componentProps(context, props);
  const Button = context.component<UiButtonProps>("ui.button");
  const active = navigationActive(raw);
  const depth = navigationDepth(raw);
  const empty = raw.empty === true && !active;
  const trailing = navigationTrailing(context, raw);
  return (
    <Button {...navigationButtonProps(raw, active, depth, empty, trailing)}>{navigationChildren(raw, trailing)}</Button>
  );
}

function headingText(raw: UiNavigationHeadingProps): ReactNode {
  return (raw.label ?? raw.children ?? "") as ReactNode;
}

function headingRest(raw: UiNavigationHeadingProps): Record<string, unknown> {
  return omitKeys(recordOf(raw), HEADING_OMIT);
}

function NavigationHeadingPlugin({ context, props }: NavigationComponentProps<UiNavigationHeadingProps>): ReactElement {
  const raw = componentProps(context, props);
  const level = raw.level ?? 2;
  const className = cn(
    "m-0 px-2.5 pb-1 text-badge font-semibold uppercase tracking-[0.04em] text-muted",
    raw.className,
  );
  const rest = headingRest(raw);
  const heading = (
    <p className={className} role="heading" aria-level={level} data-level={level} {...rest}>
      {headingText(raw)}
    </p>
  );
  if (raw.action === undefined) return heading;
  return (
    <div className="flex items-center justify-between gap-2">
      {heading}
      {raw.action as ReactNode}
    </div>
  );
}

function activeItem(
  item: UiProjectNavigationItem,
  raw: UiProjectNavigationProps,
  routeHash: string | undefined,
  homeRoute: boolean,
): boolean {
  if (item.active !== undefined) return item.active;
  if (raw.activeId !== undefined) return item.id === raw.activeId;
  if (item.href === undefined) return false;
  if (item.href === "#") return homeRoute;
  return routeHash !== undefined && item.href === routeHash;
}

function itemClickProps(
  item: UiProjectNavigationItem,
  onNavigate: UiProjectNavigationProps["onNavigate"],
): Pick<UiNavigationProps, "onNavigate"> {
  if (item.onNavigate !== undefined) return { onNavigate: item.onNavigate };
  if (onNavigate === undefined) return {};
  return {
    onNavigate: () => {
      onNavigate(item);
    },
  };
}

function itemLinkProps(
  item: UiProjectNavigationItem,
  active: boolean,
  onNavigate: UiProjectNavigationProps["onNavigate"],
): UiNavigationProps {
  return {
    label: item.label,
    text: item.label,
    id: item.id,
    active,
    ...pickDefined(recordOf(item), ITEM_KEYS),
    ...itemClickProps(item, onNavigate),
  } as UiNavigationProps;
}

function renderNavigationItem(
  context: UiComponentContext,
  item: UiProjectNavigationItem,
  active: boolean,
  onNavigate: UiProjectNavigationProps["onNavigate"],
): ReactElement {
  const Nav = context.component<UiNavigationProps>("ui.navigation");
  return <Nav {...itemLinkProps(item, active, onNavigate)} />;
}

function renderItemList(
  context: UiComponentContext,
  items: readonly UiProjectNavigationItem[],
  raw: UiProjectNavigationProps,
  routeHash: string | undefined,
  homeRoute: boolean,
): ReactElement {
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {items.map((item) => (
        <li key={item.id}>
          {renderNavigationItem(context, item, activeItem(item, raw, routeHash, homeRoute), raw.onNavigate)}
        </li>
      ))}
    </ul>
  );
}

function renderGroup(
  context: UiComponentContext,
  group: UiProjectNavigationGroup,
  index: number,
  raw: UiProjectNavigationProps,
  routeHash: string | undefined,
  homeRoute: boolean,
): ReactElement {
  const Heading = context.component<UiNavigationHeadingProps>("ui.navigation-heading");
  const heading = group.heading ?? group.label;
  const groupKey = group.id ?? heading ?? String(index);
  return (
    <section key={groupKey} className="flex flex-col gap-0.5" data-navigation-group={group.id ?? groupKey}>
      {heading !== undefined ? <Heading label={heading} /> : null}
      {renderItemList(context, group.items, raw, routeHash, homeRoute)}
    </section>
  );
}

function projectGroupBody(
  context: UiComponentContext,
  groups: readonly UiProjectNavigationGroup[],
  raw: UiProjectNavigationProps,
  routeHash: string | undefined,
  homeRoute: boolean,
): ReactNode {
  if (!groups.length) return undefined;
  return groups.map((group, index) => renderGroup(context, group, index, raw, routeHash, homeRoute));
}

function projectBody(
  context: UiComponentContext,
  raw: UiProjectNavigationProps,
  routeHash: string | undefined,
  homeRoute: boolean,
): ReactNode {
  if (raw.children !== undefined) return raw.children as ReactNode;
  return projectGroupBody(context, raw.groups ?? [], raw, routeHash, homeRoute);
}

function zoneOrList(
  explicit: unknown,
  items: readonly UiProjectNavigationItem[],
  context: UiComponentContext,
  raw: UiProjectNavigationProps,
  routeHash: string | undefined,
  homeRoute: boolean,
): ReactNode {
  if (explicit !== undefined) return explicit as ReactNode;
  if (!items.length) return undefined;
  return renderItemList(context, items, raw, routeHash, homeRoute);
}

function projectZones(
  context: UiComponentContext,
  raw: UiProjectNavigationProps,
  routeHash: string | undefined,
  homeRoute: boolean,
): { readonly top: ReactNode; readonly body: ReactNode; readonly bottom: ReactNode } {
  const items = raw.items ?? [];
  const topItems = items.filter((item) => item.section !== "bottom");
  const bottomItems = items.filter((item) => item.section === "bottom");
  return {
    top: zoneOrList(raw.top, topItems, context, raw, routeHash, homeRoute),
    body: projectBody(context, raw, routeHash, homeRoute),
    bottom: zoneOrList(raw.bottom, bottomItems, context, raw, routeHash, homeRoute),
  };
}

function routeHashFor(route: readonly string[]): string | undefined {
  return route.length > 0 ? hashHref(...route) : undefined;
}

function isHomeRoute(route: readonly string[]): boolean {
  return route.length === 0 || route[0] === undefined || route[0] === "";
}

function projectRest(raw: UiProjectNavigationProps): Record<string, unknown> {
  return omitKeys(recordOf(raw), PROJECT_OMIT);
}

function NavigationZone({
  className,
  section,
  content,
}: {
  readonly className: string;
  readonly section: "top" | "groups" | "bottom";
  readonly content: ReactNode;
}): ReactElement | null {
  if (content === undefined) return null;
  return (
    <div className={className} data-section={section}>
      {content}
    </div>
  );
}

const ROOT_CLASS = SIDEBAR_CLASSES.root;

function ProjectNavigationPlugin({ context, props }: NavigationComponentProps<UiProjectNavigationProps>): ReactElement {
  const raw = componentProps(context, props);
  const route = raw.route ?? context.route ?? [];
  const zones = projectZones(context, raw, routeHashFor(route), isHomeRoute(route));
  return (
    <div
      className={cn(ROOT_CLASS, raw.className)}
      {...(raw.label !== undefined ? { "aria-label": raw.label } : {})}
      {...projectRest(raw)}
    >
      <NavigationZone className={SIDEBAR_CLASSES.top} section="top" content={zones.top} />
      <NavigationZone
        className={cn(SIDEBAR_CLASSES.scroll, raw.scrollClassName)}
        section="groups"
        content={zones.body}
      />
      <NavigationZone className={SIDEBAR_CLASSES.bottom} section="bottom" content={zones.bottom} />
    </div>
  );
}

export default function NavigationUi({
  context,
  props,
}: UiReactComponentProps<UiNavigationProps | UiNavigationHeadingProps | UiProjectNavigationProps>): ReactElement {
  switch (context.componentId) {
    case "ui.navigation":
      return <NavigationPlugin context={context} props={props as UiNavigationProps} />;
    case "ui.navigation-heading":
      return <NavigationHeadingPlugin context={context} props={props as UiNavigationHeadingProps} />;
    default:
      return <ProjectNavigationPlugin context={context} props={props as UiProjectNavigationProps} />;
  }
}
