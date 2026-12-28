import type { KeyboardEvent, MouseEvent, ReactElement } from "react";
import {
  cn,
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiTabItem,
} from "@madarch/contract-ui";

const DEFAULT_TRIGGER =
  "ui-tabs-trigger inline-flex min-h-[var(--control-compact)] shrink-0 items-center justify-center whitespace-nowrap rounded-t-[var(--radius-row)] border-b-2 px-[7px] py-2 text-small font-medium no-underline outline-none transition-colors duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset";
const CHROME_TRIGGER =
  "ui-tabs-trigger inline-flex min-w-0 grow items-center justify-start px-2 py-1.5 text-small font-medium no-underline outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset";

export function tabHref(tab: UiTabItem): string {
  return tab.path ? hashHref(...tab.path) : (tab.href ?? `#${encodeURIComponent(tab.id)}`);
}

function nextTabIndex(key: string, current: number, length: number): number | undefined {
  const positions: Readonly<Record<string, number>> = {
    ArrowLeft: (current + length - 1) % length,
    ArrowRight: (current + 1) % length,
    Home: 0,
    End: length - 1,
  };
  return positions[key];
}

function selectTabByKey(
  key: string,
  tabs: readonly HTMLAnchorElement[],
  current: number,
): HTMLAnchorElement | undefined {
  const position = nextTabIndex(key, current, tabs.length);
  return position === undefined ? undefined : tabs[position];
}

export function moveTabFocus(event: KeyboardEvent, nav: HTMLElement | null): void {
  if (!nav) return;
  const tabs = Array.from(nav.querySelectorAll<HTMLAnchorElement>('[role="tab"]'));
  const current = tabs.findIndex((tab) => tab === event.target);
  const activeTab = tabs[current];
  if (!activeTab) return;
  if (event.key === " ") {
    event.preventDefault();
    activeTab.click();
    return;
  }
  const next = selectTabByKey(event.key, tabs, current);
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
}

export function adjacentTabId(tabs: readonly UiTabItem[], closedId: string): string | undefined {
  const index = tabs.findIndex((item) => item.id === closedId);
  return index < 0 ? undefined : (tabs[index + 1] ?? tabs[index - 1])?.id;
}

export function findTabElement(nav: HTMLElement | null, id: string | undefined): HTMLAnchorElement | undefined {
  if (!nav || !id) return undefined;
  return Array.from(nav.querySelectorAll<HTMLAnchorElement>('[role="tab"]')).find((el) => el.dataset.tabId === id);
}

function CloseTab({
  context,
  label,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly onClose: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClose}>
      <Icon name="x" size={14} />
    </Button>
  );
}

interface TabRowProps {
  readonly context: UiComponentContext;
  readonly tab: UiTabItem;
  readonly selected: boolean;
  readonly chrome: boolean;
  readonly fullWidth?: boolean;
  readonly compact?: boolean;
  readonly testId?: string;
  readonly closable: boolean;
  readonly closeLabel: string;
  readonly onSelect: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly onClose: () => void;
}

function triggerClass(chrome: boolean, selected: boolean, fullWidth: boolean, compact: boolean): string {
  if (chrome) return cn(CHROME_TRIGGER, selected ? "font-semibold text-ink" : "text-secondary hover:text-ink");
  return cn(
    DEFAULT_TRIGGER,
    fullWidth && "flex-1",
    compact && "min-h-0 py-1",
    selected
      ? "border-ink font-semibold text-ink"
      : "border-transparent hover:bg-[var(--surface-hover)] hover:text-ink",
  );
}

function rowClass(chrome: boolean, selected: boolean): string {
  if (!chrome) return "inline-flex shrink-0 items-center";
  return cn(
    "flex min-w-28 max-w-[220px] shrink-0 items-center rounded-t-[var(--radius-row)] border border-b-0",
    selected ? "border-line bg-page text-ink" : "border-transparent text-secondary hover:bg-[var(--surface-hover)]",
  );
}

function TabAnchor({
  context,
  tab,
  selected,
  chrome,
  fullWidth = false,
  compact = false,
  testId,
  closable,
  onSelect,
  onClose,
}: TabRowProps): ReactElement {
  const onAuxClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 1) return;
    event.preventDefault();
    onClose();
  };
  return (
    <a
      id={`tab-${context.instanceId}-${tab.id}`}
      data-tab-id={tab.id}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      role="tab"
      href={tabHref(tab)}
      aria-selected={selected ? "true" : "false"}
      data-state={selected ? "active" : "inactive"}
      tabIndex={selected ? 0 : -1}
      aria-current={selected ? "page" : undefined}
      onClick={onSelect}
      onAuxClick={closable ? onAuxClick : undefined}
      className={triggerClass(chrome, selected, fullWidth, compact)}
    >
      {chrome ? <span className="truncate">{tab.label}</span> : tab.label}
    </a>
  );
}

export function TabRow(props: TabRowProps): ReactElement {
  const anchor = <TabAnchor {...props} />;
  if (!props.chrome && !props.closable) return anchor;
  return (
    <div className={rowClass(props.chrome, props.selected)}>
      {anchor}
      {props.closable ? <CloseTab context={props.context} label={props.closeLabel} onClose={props.onClose} /> : null}
    </div>
  );
}
