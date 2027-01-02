import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiReadingRouteItem,
  type UiReadingRouteProps,
} from "@madarch/contract-ui";

const str = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function routeLabel(item: UiReadingRouteItem): string | undefined {
  return str(item.label) ?? str(item.title);
}

function routeContext(item: UiReadingRouteItem): string | undefined {
  return str(item.context) ?? str(item.description);
}

function hasRouteIdentity(item: UiReadingRouteItem, label: string | undefined): boolean {
  return Boolean(label ?? item.context ?? item.description ?? item.href);
}

function singleRoute(raw: UiReadingRouteProps): UiReadingRouteItem | undefined {
  const item = raw.item ?? raw;
  const label = routeLabel(item);
  if (!hasRouteIdentity(item, label)) return undefined;
  return {
    id: str(item.id),
    label,
    kind: str(item.kind),
    context: routeContext(item),
    href: str(item.href),
    active: item.active ?? item.current,
    onSelect: item.onSelect,
  } as UiReadingRouteItem;
}

function routeItems(raw: UiReadingRouteProps): readonly UiReadingRouteItem[] {
  const list = raw.items ?? raw.routes;
  if (list) return list;
  const single = singleRoute(raw);
  return single ? [single] : [];
}

function RouteControl({
  context,
  item,
  label,
  active,
}: {
  readonly context: UiComponentContext;
  readonly item: UiReadingRouteItem;
  readonly label: string;
  readonly active: boolean;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const href = str(item.href);
  const common = {
    variant: "link" as const,
    size: "sm" as const,
    fit: true,
    ...(active ? { "aria-current": "location" as const } : {}),
  };
  if (href)
    return (
      <Button {...common} href={href}>
        {label}
      </Button>
    );
  if (item.onSelect) {
    return (
      <Button {...common} onClick={() => item.onSelect?.()}>
        {label}
      </Button>
    );
  }
  return <span className={cn("text-small font-medium", active ? "text-ink" : "text-secondary")}>{label}</span>;
}

function RouteRow({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: UiReadingRouteItem;
}): ReactElement | null {
  const label = str(item.label) ?? str(item.title);
  if (!label) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const contextLine = str(item.context) ?? str(item.description);
  const kind = str(item.kind);
  const active = item.active === true || item.current === true;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <RouteControl context={context} item={item} label={label} active={active} />
        {kind ? <Badge variant="outline">{kind}</Badge> : null}
      </span>
      {contextLine ? <span className="text-meta text-muted">{contextLine as ReactNode}</span> : null}
    </div>
  );
}

export default function ReadingRoutePlugin({
  context,
  props,
}: UiReactComponentProps<UiReadingRouteProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiReadingRouteProps;
  const items = routeItems(raw);
  const testId = str(raw.testId) ?? str(raw["data-testid"]) ?? "reading-route";
  return (
    <div data-testid={testId} className={cn("ui-reading-route flex min-w-0 flex-col gap-2", raw.className)}>
      {items.map((item, index) => (
        <RouteRow
          key={str(item.id) ?? `${str(item.label) ?? str(item.title) ?? "route"}:${String(index)}`}
          context={context}
          item={item}
        />
      ))}
    </div>
  );
}
