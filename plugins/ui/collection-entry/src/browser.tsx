import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactElement,
  ReactNode,
} from "react";
import {
  cn,
  type UiBadgeProps,
  type UiCollectionEntryProps,
  type UiComponentContext,
  type UiComponentType,
  type UiEntityRowProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const INTERACTIVE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA"]);

function clickedInteractive(event: ReactMouseEvent<HTMLDivElement>): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  let node: Element | null = target;
  while (node && node !== event.currentTarget) {
    if (INTERACTIVE_TAGS.has(node.tagName)) return true;
    node = node.parentElement;
  }
  return false;
}

function stageBadge(context: UiComponentContext, raw: UiCollectionEntryProps): ReactElement | null {
  const text = raw.stageLabel ?? raw.stage;
  if (!text) return null;
  if (context.hasReactComponent?.("ui.badge")) {
    const Badge = context.component<UiBadgeProps>("ui.badge");
    return <Badge variant="outline">{raw.stageLabel ?? raw.stage}</Badge>;
  }
  return <span className="text-meta text-muted">{text}</span>;
}

function handleClick(raw: UiCollectionEntryProps, event: ReactMouseEvent<HTMLDivElement>): void {
  if (raw.disabled || clickedInteractive(event)) return;
  raw.onSelect?.();
}

function handleKey(raw: UiCollectionEntryProps, event: ReactKeyboardEvent<HTMLDivElement>): void {
  raw.onKeyDown?.({
    key: event.key,
    preventDefault: () => {
      event.preventDefault();
    },
  });
  if (raw.disabled) return;
  if (event.key === "Enter") {
    event.preventDefault();
    (raw.onOpen ?? raw.onSelect)?.();
  } else if (event.key === " ") {
    event.preventDefault();
    raw.onSelect?.();
  }
}

function rowBaseProps(raw: UiCollectionEntryProps, testId: string): UiEntityRowProps {
  return {
    label: raw.label as ReactNode,
    testId: `${testId}-row`,
    ...(raw.description !== undefined ? { description: raw.description } : {}),
    ...(raw.context !== undefined ? { context: raw.context } : {}),
    ...(raw.source !== undefined ? { source: raw.source } : {}),
    ...(raw.meta !== undefined ? { meta: raw.meta } : {}),
  };
}

function rowTrailing(raw: UiCollectionEntryProps, stage: ReactNode): ReactNode {
  if (!stage) return raw.trailing as ReactNode;
  return (
    <span className="flex items-center gap-1.5">
      {raw.trailing as ReactNode}
      {stage}
    </span>
  );
}

function rowLinkProps(raw: UiCollectionEntryProps, stage: ReactNode): Partial<UiEntityRowProps> {
  return {
    ...(raw.leading !== undefined ? { leading: raw.leading } : {}),
    ...(raw.trailing !== undefined || stage ? { trailing: rowTrailing(raw, stage) } : {}),
    ...(raw.actions !== undefined ? { actions: raw.actions } : {}),
    ...(raw.href ? { href: raw.href } : {}),
    ...(raw.disabled !== undefined ? { disabled: raw.disabled } : {}),
  };
}

function entryClass(raw: UiCollectionEntryProps, interactive: boolean): string {
  return cn(
    "min-w-0 rounded-[var(--radius-row)] px-2 py-1.5 outline-none transition-colors",
    interactive
      ? "cursor-pointer hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring,var(--border-focus))]"
      : "",
    raw.selected ? "bg-[var(--surface-active)]" : "",
    raw.disabled ? "pointer-events-none opacity-60" : "",
    raw.className,
  );
}

function EntryFallback({
  raw,
  label,
  stage,
}: {
  readonly raw: UiCollectionEntryProps;
  readonly label: ReactNode;
  readonly stage: ReactNode;
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-start gap-2">
        <span className="min-w-0 flex-1 break-words font-medium text-ink">{label}</span>
        {stage}
      </div>
      {raw.description !== undefined ? (
        <span className="break-words text-small text-secondary">{raw.description as ReactNode}</span>
      ) : null}
      {raw.context || raw.source || raw.meta ? (
        <span className="flex flex-wrap items-center gap-1.5 text-meta text-muted">
          {raw.context as ReactNode}
          {raw.source as ReactNode}
          {raw.meta as ReactNode}
        </span>
      ) : null}
    </div>
  );
}

interface EntryDomProps {
  readonly id?: string;
  readonly role?: string;
  readonly tabIndex?: number;
  readonly "aria-selected": boolean;
  readonly "aria-disabled": boolean;
  readonly "data-stage"?: string;
  readonly className: string;
  readonly onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  readonly "data-testid": string;
}

function pickEntityRow(context: UiComponentContext): UiComponentType<UiEntityRowProps> | undefined {
  return context.hasReactComponent?.("ui.entity-row")
    ? context.component<UiEntityRowProps>("ui.entity-row")
    : undefined;
}

function entryTabIndex(raw: UiCollectionEntryProps, interactive: boolean): number | undefined {
  if (raw.disabled) return raw.tabIndex ?? -1;
  if (interactive) return raw.tabIndex ?? 0;
  return raw.tabIndex;
}

function entryDomProps(raw: UiCollectionEntryProps, interactive: boolean, testId: string): EntryDomProps {
  const tabIndex = entryTabIndex(raw, interactive);
  return {
    ...(raw.id !== undefined ? { id: raw.id } : {}),
    ...(raw.role !== undefined ? { role: raw.role } : {}),
    ...(tabIndex !== undefined ? { tabIndex } : {}),
    "aria-selected": raw.selected === true,
    "aria-disabled": raw.disabled === true,
    ...(raw.stage ? { "data-stage": raw.stage } : {}),
    className: entryClass(raw, interactive),
    onClick: (event) => {
      handleClick(raw, event);
    },
    onKeyDown: (event) => {
      handleKey(raw, event);
    },
    "data-testid": testId,
  };
}

export default function CollectionEntry({
  context,
  props,
}: UiReactComponentProps<UiCollectionEntryProps>): ReactElement {
  const raw = (props ?? context.props) as UiCollectionEntryProps;
  const testId = raw.testId ?? raw["data-testid"] ?? "collection-entry";
  const label = raw.label as ReactNode;
  const stage = stageBadge(context, raw);
  const interactive = Boolean(raw.onSelect ?? raw.onOpen);
  const EntityRow = pickEntityRow(context);
  return (
    <div {...entryDomProps(raw, interactive, testId)}>
      {EntityRow ? (
        <EntityRow {...rowBaseProps(raw, testId)} {...rowLinkProps(raw, stage)} />
      ) : (
        <EntryFallback raw={raw} label={label} stage={stage} />
      )}
    </div>
  );
}
