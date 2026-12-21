import type { MouseEvent, ReactElement } from "react";
import {
  cn,
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiTabItem,
} from "@madarch/contract-ui";

const DEFAULT_TRIGGER =
  "ui-tabs-trigger -mb-px inline-flex min-h-[var(--control-compact)] items-center justify-center whitespace-nowrap rounded-t-[var(--radius-row)] border-b-2 px-3 py-2 text-small font-medium no-underline outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset";
const CHROME_TRIGGER =
  "ui-tabs-trigger inline-flex min-w-0 grow items-center justify-start px-2 py-1.5 text-small font-medium no-underline outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset";

export function tabHref(tab: UiTabItem): string {
  return tab.path ? hashHref(...tab.path) : (tab.href ?? `#${encodeURIComponent(tab.id)}`);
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
  readonly closable: boolean;
  readonly closeLabel: string;
  readonly onSelect: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly onClose: () => void;
}

function triggerClass(chrome: boolean, selected: boolean): string {
  if (chrome) return cn(CHROME_TRIGGER, selected ? "font-semibold text-ink" : "text-secondary hover:text-ink");
  return cn(
    DEFAULT_TRIGGER,
    selected
      ? "border-ink font-semibold text-ink"
      : "border-transparent hover:bg-[var(--surface-hover)] hover:text-ink",
  );
}

function rowClass(chrome: boolean, selected: boolean): string {
  if (!chrome) return "inline-flex items-center";
  return cn(
    "flex min-w-28 max-w-[220px] shrink-0 items-center rounded-t-md border border-b-0",
    selected ? "border-line bg-page text-ink" : "border-transparent text-secondary hover:bg-[var(--surface-hover)]",
  );
}

function TabAnchor({ context, tab, selected, chrome, closable, onSelect, onClose }: TabRowProps): ReactElement {
  const onAuxClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 1) return;
    event.preventDefault();
    onClose();
  };
  return (
    <a
      id={`tab-${context.instanceId}-${tab.id}`}
      role="tab"
      href={tabHref(tab)}
      aria-selected={selected ? "true" : "false"}
      tabIndex={selected ? 0 : -1}
      aria-current={selected ? "page" : undefined}
      onClick={onSelect}
      onAuxClick={closable ? onAuxClick : undefined}
      className={triggerClass(chrome, selected)}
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
      {props.closable ? (
        <CloseTab context={props.context} label={props.closeLabel} onClose={props.onClose} />
      ) : null}
    </div>
  );
}
