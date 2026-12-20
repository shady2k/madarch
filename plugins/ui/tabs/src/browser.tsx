import { t } from "./messages.ts";
import { useRef, useState, type MouseEvent, type ReactElement } from "react";
import { hashHref, record, route, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { cn } from "@madarch/ui-primitives";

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

function tabsFromOperations(ctx: UiComponentContext): TabItem[] {
  const space = nonEmpty(ctx.props?.space);
  const ops = ctx.operations.flatMap((op) => {
    const meta = op.collection;
    if (!meta || (space && meta.space !== space)) return [];
    return [{ id: op.name, label: meta.label, path: ["collection", op.name] }];
  });
  if (ctx.props?.includeSystem === true) {
    return [
      { id: "operations", label: t("operations"), path: ["operations"] },
      { id: "plugins", label: t("plugins"), path: ["plugins"] },
      ...ops,
    ];
  }
  return ops;
}

function resolveTabs(ctx: UiComponentContext): TabItem[] {
  const raw = ctx.props?.tabs ?? record(ctx.data)?.items ?? ctx.data;
  return Array.isArray(raw)
    ? raw.map(parseTab).filter((item): item is TabItem => item !== undefined)
    : tabsFromOperations(ctx);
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

export default function TabsComponent({ context }: UiReactComponentProps): ReactElement {
  const tabs = resolveTabs(context);
  const [active, setActive] = useState(() => initialActiveId(context, tabs));
  const navRef = useRef<HTMLElement>(null);
  const label = nonEmpty(context.props?.label) ?? "Workspace tabs";

  const handleSelect = (tab: TabItem) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!tab.path && !tab.href) event.preventDefault();
    setActive(tab.id);
    navRef.current?.dispatchEvent(
      new CustomEvent("madarch:tab-change", {
        detail: { instanceId: context.instanceId, tabId: tab.id },
        bubbles: true,
      }),
    );
  };

  return (
    <nav
      ref={navRef}
      role="tablist"
      aria-label={label}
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
