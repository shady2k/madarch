import { t } from "./messages.ts";
import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from "react";
import { cn, hashHref, record, route, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";

interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly path?: readonly string[];
  readonly href?: string;
  readonly active?: boolean;
}

const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function optionalTabProps(row: Record<string, unknown>) {
  const parts = Array.isArray(row.path) ? row.path.filter((p): p is string => typeof p === "string") : [];
  const href = nonEmpty(row.href);
  return {
    ...(parts.length ? { path: parts } : {}),
    ...(href ? { href } : {}),
    ...(row.active === true ? { active: true } : {}),
  };
}

function parseTab(raw: unknown): TabItem | undefined {
  const row = record(raw);
  const label = row ? nonEmpty(row.label)?.trim() : undefined;
  if (!row || !label) return undefined;
  return { id: nonEmpty(row.id) ?? label, label, ...optionalTabProps(row) };
}

function resolveTabs(ctx: UiComponentContext): TabItem[] {
  const raw = ctx.props?.items ?? ctx.props?.tabs ?? record(ctx.data)?.items ?? ctx.data;
  return Array.isArray(raw) ? raw.map(parseTab).filter((item): item is TabItem => item !== undefined) : [];
}

function tabHref(tab: TabItem): string {
  return tab.path ? hashHref(...tab.path) : (tab.href ?? `#${encodeURIComponent(tab.id)}`);
}

function currentRouteHash(): string {
  const [view, name] = route();
  return view === "collection" || view === "page" ? hashHref(view, name ?? "") : hashHref(view || "operations");
}

function initialActiveId(ctx: UiComponentContext, tabs: readonly TabItem[]): string {
  const explicit = nonEmpty(ctx.props?.activeId);
  if (explicit) return explicit;
  const activeHash = currentRouteHash();
  return tabs.find((t) => t.active === true || tabHref(t) === activeHash)?.id ?? "";
}

const TAB_TRIGGER_CLS =
  "ui-tabs-trigger -mb-px inline-flex min-h-[var(--control-compact)] items-center justify-center whitespace-nowrap rounded-t-[var(--radius-row)] border-b-2 px-3 py-2 text-small font-medium no-underline outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset";

function TabLink({
  tab,
  instanceId,
  selected,
  onSelect,
}: {
  tab: TabItem;
  instanceId: string;
  selected: boolean;
  onSelect: (event: MouseEvent<HTMLAnchorElement>) => void;
}): ReactElement {
  return (
    <a
      id={`tab-${instanceId}-${tab.id}`}
      role="tab"
      href={tabHref(tab)}
      aria-selected={selected ? "true" : "false"}
      tabIndex={selected ? 0 : -1}
      aria-current={selected ? "page" : undefined}
      onClick={onSelect}
      className={cn(
        TAB_TRIGGER_CLS,
        selected
          ? "border-ink font-semibold text-ink"
          : "border-transparent hover:bg-[var(--surface-hover)] hover:text-ink",
      )}
    >
      {tab.label}
    </a>
  );
}

function moveTabFocus(event: KeyboardEvent, nav: HTMLElement | null): void {
  const tabs = Array.from(nav?.querySelectorAll<HTMLAnchorElement>('[role="tab"]') ?? []);
  const current = tabs.findIndex((tab) => tab === event.target);
  if (current < 0) return;
  const positions: Readonly<Record<string, number>> = {
    ArrowLeft: (current + tabs.length - 1) % tabs.length,
    ArrowRight: (current + 1) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  };
  const position = positions[event.key];
  const next = position === undefined ? undefined : tabs[position];
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
}

export default function TabsComponent({ context }: UiReactComponentProps): ReactElement {
  const tabs = resolveTabs(context);
  const [local, setLocal] = useState(() => initialActiveId(context, tabs) || tabs[0]?.id);
  const active = nonEmpty(context.props?.activeId) ?? local;
  const navRef = useRef<HTMLElement>(null);
  const label = nonEmpty(context.props?.label) ?? t("workspace-tabs");
  const onSelect = context.props?.onSelect;
  const select = (id: string) => {
    if (typeof onSelect === "function") (onSelect as (id: string) => void)(id);
    else setLocal(id);
  };

  const handleSelect = (tab: TabItem) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!tab.path && !tab.href) event.preventDefault();
    select(tab.id);
  };

  return (
    <nav
      ref={navRef}
      role="tablist"
      aria-label={label}
      onKeyDown={(event) => {
        moveTabFocus(event, navRef.current);
      }}
      data-active-tab={active || undefined}
      className="ui-tabs ui-tabs-list inline-flex max-w-full flex-wrap items-center gap-1 border-b border-line text-secondary"
    >
      {tabs.map((tab) => (
        <TabLink
          key={tab.id}
          tab={tab}
          instanceId={context.instanceId}
          selected={tab.id === active}
          onSelect={handleSelect(tab)}
        />
      ))}
    </nav>
  );
}
