import { t } from "./messages.ts";
import { useEffect, useRef, useState, type MouseEvent, type ReactElement } from "react";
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
import { TabRow, adjacentTabId, findTabElement, moveTabFocus, tabHref } from "./tab-item.tsx";

const nonEmpty = (v: string | undefined): string | undefined => (typeof v === "string" && v ? v : undefined);

function tabText(row: object, key: "href" | "label" | "id"): string | undefined {
  const value = record(row)?.[key];
  return typeof value === "string" ? nonEmpty(value) : undefined;
}

function optionalTabProps(input: object) {
  const row = record(input) ?? {};
  const parts = Array.isArray(row.path) ? row.path.filter((p): p is string => typeof p === "string") : [];
  const href = tabText(row, "href");
  return {
    ...(parts.length ? { path: parts } : {}),
    ...(href ? { href } : {}),
    ...(row.active === true ? { active: true } : {}),
    ...(typeof row.closable === "boolean" ? { closable: row.closable } : {}),
  };
}

function parseTab(raw: object): UiTabItem | undefined {
  const row = record(raw);
  const label = row ? tabText(row, "label")?.trim() : undefined;
  if (!row || !label) return undefined;
  return { id: tabText(row, "id") ?? label, label, ...optionalTabProps(row) };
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

const DEFAULT_LIST =
  "ui-tabs ui-tabs-list flex max-w-full min-w-0 flex-nowrap items-center gap-0 overflow-x-auto overflow-y-hidden border-b border-line text-secondary [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-1";
const CHROME_LIST =
  "ui-tabs ui-tabs-list flex shrink-0 min-h-[38px] items-end gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-line bg-chrome px-3 pt-1.5 wide:px-[27px]";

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

function listClasses(chrome: boolean, fullWidth: boolean, extra?: string): string {
  return cn(chrome ? CHROME_LIST : DEFAULT_LIST, fullWidth && !chrome && "flex w-full", extra);
}

function rawTabsProps(context: UiComponentContext, props?: UiTabsProps): UiTabsProps {
  return (props ?? context.props ?? {}) as UiTabsProps;
}

function useCloseFocus(
  navRef: { readonly current: HTMLElement | null },
  tabs: readonly UiTabItem[],
  active: string | undefined,
  onClose: UiTabsProps["onClose"],
): (tabId: string) => void {
  const pendingFocus = useRef<{ readonly closedId: string; readonly nextId?: string } | null>(null);
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || tabs.some((tab) => tab.id === pending.closedId)) return;
    pendingFocus.current = null;
    const targetId = tabs.some((tab) => tab.id === pending.nextId) ? pending.nextId : active;
    findTabElement(navRef.current, targetId)?.focus();
  }, [active, navRef, tabs]);
  return (tabId: string) => {
    if (!onClose) return;
    if (navRef.current?.contains(document.activeElement)) {
      const nextId = adjacentTabId(tabs, tabId);
      pendingFocus.current = nextId ? { closedId: tabId, nextId } : { closedId: tabId };
    }
    onClose(tabId);
  };
}

export default function TabsComponent({ context, props }: UiReactComponentProps<UiTabsProps>): ReactElement | null {
  const raw = rawTabsProps(context, props);
  const tabs = resolveTabs(context, raw);
  const [local, setLocal] = useState(() => initialActiveId(raw, tabs) || tabs[0]?.id);
  const active = nonEmpty(raw.activeId) ?? local;
  const navRef = useRef<HTMLElement>(null);
  const chrome = raw.variant === "chrome";
  const fullWidth = raw.fullWidth === true;
  const testId = raw.testId ?? raw["data-testid"];
  const closeTab = useCloseFocus(navRef, tabs, active, raw.onClose);
  if (chrome && !tabs.length) return null;
  return (
    <nav
      ref={navRef}
      role="tablist"
      aria-label={nonEmpty(raw.label) ?? t("workspace-tabs")}
      onKeyDown={(event) => {
        moveTabFocus(event, navRef.current);
      }}
      data-active-tab={active || undefined}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={listClasses(chrome, fullWidth, raw.className)}
    >
      {tabs.map((tab) => (
        <TabRow
          key={tab.id}
          context={context}
          tab={tab}
          selected={tab.id === active}
          chrome={chrome}
          fullWidth={fullWidth}
          compact={raw.compact === true}
          {...(testId === undefined ? {} : { testId: `${testId}-${tab.id}` })}
          closable={isClosable(raw, tab, tabs.length)}
          closeLabel={resolveCloseLabel(raw.closeLabel, tab.label)}
          onSelect={makeSelectHandler(tab, raw.onSelect, setLocal)}
          onClose={() => {
            closeTab(tab.id);
          }}
        />
      ))}
    </nav>
  );
}
