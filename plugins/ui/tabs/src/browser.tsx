import { t } from "./messages.ts";
import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from "react";
import {
  cn,
  hashHref,
  record,
  route,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiTabItem,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { TabRow, tabHref } from "./tab-item.tsx";

const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function optionalTabProps(row: Record<string, unknown>) {
  const parts = Array.isArray(row.path) ? row.path.filter((p): p is string => typeof p === "string") : [];
  const href = nonEmpty(row.href);
  return {
    ...(parts.length ? { path: parts } : {}),
    ...(href ? { href } : {}),
    ...(row.active === true ? { active: true } : {}),
    ...(typeof row.closable === "boolean" ? { closable: row.closable } : {}),
  };
}

function parseTab(raw: unknown): UiTabItem | undefined {
  const row = record(raw);
  const label = row ? nonEmpty(row.label)?.trim() : undefined;
  if (!row || !label) return undefined;
  return { id: nonEmpty(row.id) ?? label, label, ...optionalTabProps(row) };
}

function resolveTabs(ctx: UiComponentContext, rawProps: UiTabsProps): UiTabItem[] {
  const raw = rawProps.items ?? rawProps.tabs ?? record(ctx.data)?.items ?? ctx.data;
  return Array.isArray(raw) ? raw.map(parseTab).filter((item): item is UiTabItem => item !== undefined) : [];
}

function currentRouteHash(): string {
  const [view, name] = route();
  return view === "collection" || view === "page" ? hashHref(view, name ?? "") : hashHref(view || "operations");
}

function initialActiveId(rawProps: UiTabsProps, tabs: readonly UiTabItem[]): string {
  const explicit = nonEmpty(rawProps.activeId);
  if (explicit) return explicit;
  const activeHash = currentRouteHash();
  return tabs.find((item) => item.active === true || tabHref(item) === activeHash)?.id ?? "";
}

function resolveCloseLabel(closeLabel: UiTabsProps["closeLabel"], name: string): string {
  if (typeof closeLabel === "function") return closeLabel(name);
  return nonEmpty(closeLabel) ?? t("close-tab", { name });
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

const DEFAULT_LIST =
  "ui-tabs ui-tabs-list inline-flex max-w-full flex-wrap items-center gap-1 border-b border-line text-secondary";
const CHROME_LIST =
  "ui-tabs ui-tabs-list flex min-h-[38px] items-end gap-1 overflow-x-auto border-b border-line bg-chrome px-3 pt-1.5 wide:px-[27px]";

function isClosable(raw: UiTabsProps, tab: UiTabItem, count: number): boolean {
  return typeof raw.onClose === "function" && (tab.closable ?? count > 1);
}

function makeSelectHandler(
  tab: UiTabItem,
  onSelect: UiTabsProps["onSelect"],
  setLocal: (id: string) => void,
): (event: MouseEvent<HTMLAnchorElement>) => void {
  return (event) => {
    if (!tab.path && !tab.href) event.preventDefault();
    if (typeof onSelect === "function") onSelect(tab.id);
    else setLocal(tab.id);
  };
}

function listClasses(chrome: boolean, extra?: string): string {
  return cn(chrome ? CHROME_LIST : DEFAULT_LIST, extra);
}

function rawTabsProps(context: UiComponentContext, props?: UiTabsProps): UiTabsProps {
  return (props ?? context.props ?? {}) as UiTabsProps;
}

export default function TabsComponent({ context, props }: UiReactComponentProps<UiTabsProps>): ReactElement | null {
  const raw = rawTabsProps(context, props);
  const tabs = resolveTabs(context, raw);
  const [local, setLocal] = useState(() => initialActiveId(raw, tabs) || tabs[0]?.id);
  const active = nonEmpty(raw.activeId) ?? local;
  const navRef = useRef<HTMLElement>(null);
  const chrome = raw.variant === "chrome";
  if (chrome && !tabs.length) return null;
  const onClose = raw.onClose;
  return (
    <nav
      ref={navRef}
      role="tablist"
      aria-label={nonEmpty(raw.label) ?? t("workspace-tabs")}
      onKeyDown={(event) => {
        moveTabFocus(event, navRef.current);
      }}
      data-active-tab={active || undefined}
      className={listClasses(chrome, raw.className)}
    >
      {tabs.map((tab) => (
        <TabRow
          key={tab.id}
          context={context}
          tab={tab}
          selected={tab.id === active}
          chrome={chrome}
          closable={isClosable(raw, tab, tabs.length)}
          closeLabel={resolveCloseLabel(raw.closeLabel, tab.label)}
          onSelect={makeSelectHandler(tab, raw.onSelect, setLocal)}
          onClose={() => {
            if (onClose) onClose(tab.id);
          }}
        />
      ))}
    </nav>
  );
}
