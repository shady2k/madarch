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

function isAriaCurrent(value: UiNavigationProps["aria-current"]): boolean {
  return value !== undefined && value !== false && value !== "false";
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
  const {
    label: _label,
    text: _text,
    children: _children,
    icon: _icon,
    iconTone: _iconTone,
    href: _href,
    active: _active,
    current: _current,
    empty: _empty,
    depth: _depth,
    count: _count,
    total: _total,
    countVariant: _countVariant,
    facet: _facet,
    pending: _pending,
    trailing: _trailing,
    size: _size,
    variant: _variant,
    target: _target,
    rel: _rel,
    disabled: _disabled,
    disabledReason: _disabledReason,
    fit: _fit,
    onNavigate: _onNavigate,
    onClick: _onClick,
    "aria-current": _ariaCurrent,
    className: _className,
    ...rest
  } = raw as UiNavigationProps & Record<string, unknown>;
  void [
    _label,
    _text,
    _children,
    _icon,
    _iconTone,
    _href,
    _active,
    _current,
    _empty,
    _depth,
    _count,
    _total,
    _countVariant,
    _facet,
    _pending,
    _trailing,
    _size,
    _variant,
    _target,
    _rel,
    _disabled,
    _disabledReason,
    _fit,
    _onNavigate,
    _onClick,
    _ariaCurrent,
    _className,
  ];
  return rest;
}

function NavigationPlugin({
  context,
  props,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly props: UiNavigationProps;
}): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiNavigationProps;
  const Button = context.component<UiButtonProps>("ui.button");
  const active = Boolean(raw.active ?? raw.current ?? isAriaCurrent(raw["aria-current"]));
  const depth = navigationDepth(raw);
  const empty = Boolean(raw.empty) && !active;
  const size = raw.size ?? (depth > 0 ? "sm" : "default");
  const className = cn(
    depth > 0
      ? active
        ? SIDEBAR_CLASSES.itemActive
        : SIDEBAR_CLASSES.itemIdle
      : active
        ? SIDEBAR_CLASSES.linkActive
        : SIDEBAR_CLASSES.linkIdle,
    depthClass(depth),
    empty && "text-muted",
    raw.className,
  );
  const trailing = raw.trailing ?? countBadge(context, raw);
  const buttonProps: UiButtonProps = {
    ...navigationRest(raw),
    variant: raw.variant ?? "nav",
    size,
    className,
    ...(raw.href !== undefined ? { href: raw.href } : {}),
    ...(raw.target !== undefined ? { target: raw.target } : {}),
    ...(raw.rel !== undefined ? { rel: raw.rel } : {}),
    ...(raw.disabled !== undefined ? { disabled: raw.disabled } : {}),
    ...(raw.disabledReason !== undefined ? { disabledReason: raw.disabledReason } : {}),
    ...(raw.fit !== undefined ? { fit: raw.fit } : {}),
    ...(raw.icon !== undefined ? { icon: raw.icon } : {}),
    ...(raw.iconTone !== undefined ? { iconTone: raw.iconTone } : {}),
    ...(trailing !== undefined ? { trailing } : {}),
    ...(active ? { "aria-current": "page" as const } : {}),
    ...(raw.onClick !== undefined
      ? { onClick: raw.onClick }
      : raw.onNavigate !== undefined
        ? { onClick: () => raw.onNavigate?.() }
        : {}),
  } as UiButtonProps;
  return <Button {...buttonProps}>{navigationText(raw)}</Button>;
}

function headingText(raw: UiNavigationHeadingProps): unknown {
  return raw.label ?? raw.children ?? "";
}

function headingRest(raw: UiNavigationHeadingProps): Record<string, unknown> {
  const {
    label: _label,
    children: _children,
    action: _action,
    level: _level,
    className: _className,
    ...rest
  } = raw as UiNavigationHeadingProps & Record<string, unknown>;
  void [_label, _children, _action, _level, _className];
  return rest;
}

function NavigationHeadingPlugin({
  context,
  props,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly props: UiNavigationHeadingProps;
}): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiNavigationHeadingProps;
  const level = raw.level ?? 2;
  const className = cn(
    "m-0 px-2.5 pb-1 text-badge font-semibold uppercase tracking-[0.04em] text-muted",
    raw.className,
  );
  const rest = headingRest(raw);
  const text = headingText(raw) as ReactNode;
  if (raw.action === undefined) {
    return (
      <p className={className} role="heading" aria-level={level} data-level={level} {...rest}>
        {text}
      </p>
    );
  }
  return (
    <div className="flex items-center justify-between gap-2">
      <p className={className} role="heading" aria-level={level} data-level={level} {...rest}>
        {text}
      </p>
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

function renderNavigationItem(
  context: UiComponentContext,
  item: UiProjectNavigationItem,
  active: boolean,
  onNavigate: UiProjectNavigationProps["onNavigate"],
): ReactElement {
  const Nav = context.component<UiNavigationProps>("ui.navigation");
  const navProps: UiNavigationProps = {
    label: item.label,
    text: item.label,
    id: item.id,
    active,
    ...(item.href !== undefined ? { href: item.href } : {}),
    ...(item.icon !== undefined ? { icon: item.icon } : {}),
    ...(item.iconTone !== undefined ? { iconTone: item.iconTone } : {}),
    ...(item.empty !== undefined ? { empty: item.empty } : {}),
    ...(item.depth !== undefined ? { depth: item.depth } : {}),
    ...(item.count !== undefined ? { count: item.count } : {}),
    ...(item.countVariant !== undefined ? { countVariant: item.countVariant } : {}),
    ...(item.facet !== undefined ? { facet: item.facet } : {}),
    ...(item.pending !== undefined ? { pending: item.pending } : {}),
    ...(item["data-testid"] !== undefined ? { "data-testid": item["data-testid"] } : {}),
    ...(item.onNavigate !== undefined
      ? { onNavigate: item.onNavigate }
      : onNavigate !== undefined
        ? { onNavigate: () => onNavigate(item) }
        : {}),
  };
  return <Nav {...navProps} />;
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
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {group.items.map((item) => (
          <li key={item.id}>
            {renderNavigationItem(context, item, activeItem(item, raw, routeHash, homeRoute), raw.onNavigate)}
          </li>
        ))}
      </ul>
    </section>
  );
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

const ROOT_CLASS = SIDEBAR_CLASSES.root;

function ProjectNavigationPlugin({
  context,
  props,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly props: UiProjectNavigationProps;
}): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiProjectNavigationProps;
  const route = raw.route ?? context.route ?? [];
  const homeRoute = route.length === 0 || route[0] === undefined || route[0] === "";
  const routeHash = route.length > 0 ? hashHref(...route) : undefined;
  const items = raw.items ?? [];
  const topItems = items.filter((item) => item.section !== "bottom");
  const bottomItems = items.filter((item) => item.section === "bottom");
  const groups = raw.groups ?? [];
  const top =
    raw.top !== undefined
      ? (raw.top as ReactNode)
      : topItems.length > 0
        ? renderItemList(context, topItems, raw, routeHash, homeRoute)
        : undefined;
  const bottom =
    raw.bottom !== undefined
      ? (raw.bottom as ReactNode)
      : bottomItems.length > 0
        ? renderItemList(context, bottomItems, raw, routeHash, homeRoute)
        : undefined;
  const body =
    raw.children !== undefined
      ? (raw.children as ReactNode)
      : groups.length > 0
        ? groups.map((group, index) => renderGroup(context, group, index, raw, routeHash, homeRoute))
        : undefined;
  const {
    label,
    children: _children,
    top: _top,
    bottom: _bottom,
    scrollClassName,
    items: _items,
    groups: _groups,
    route: _route,
    activeId: _activeId,
    onNavigate: _onNavigate,
    className,
    ...rest
  } = raw as UiProjectNavigationProps & Record<string, unknown>;
  void [_children, _top, _bottom, _items, _groups, _route, _activeId, _onNavigate];
  return (
    <div className={cn(ROOT_CLASS, className)} {...(label !== undefined ? { "aria-label": label } : {})} {...rest}>
      {top !== undefined ? (
        <div className={SIDEBAR_CLASSES.top} data-section="top">
          {top}
        </div>
      ) : null}
      {body !== undefined ? (
        <div className={cn(SIDEBAR_CLASSES.scroll, scrollClassName)} data-section="groups">
          {body}
        </div>
      ) : null}
      {bottom !== undefined ? (
        <div className={SIDEBAR_CLASSES.bottom} data-section="bottom">
          {bottom}
        </div>
      ) : null}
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
