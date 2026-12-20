import { useRef, type KeyboardEvent, type MouseEvent, type ReactElement } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

interface PageTab {
  readonly key: string;
  readonly title: string;
}

interface PageTabsProps {
  readonly tabs: readonly PageTab[];
  readonly activeKey: string;
  readonly label: string;
  readonly closeLabel: (title: string) => string;
  readonly onActivate: (key: string) => void;
  readonly onClose: (key: string) => void;
}

type TabButtonProps = Omit<UiButtonProps, "onKeyDown"> & {
  readonly onAuxClick?: (event: MouseEvent) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly "aria-selected"?: boolean;
};

function keyboardIndex(event: KeyboardEvent, index: number, length: number): number | undefined {
  if (event.key === "Home") return 0;
  if (event.key === "End") return length - 1;
  if (event.key === "ArrowLeft") return (index + length - 1) % length;
  if (event.key === "ArrowRight") return (index + 1) % length;
  return undefined;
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
    <Button variant="ghost" size="icon" aria-label={label} onClick={onClose}>
      <Icon name="x" size={14} />
    </Button>
  );
}

function Tab({
  context,
  item,
  props,
}: {
  readonly context: UiComponentContext;
  readonly item: PageTab;
  readonly props: PageTabsProps;
}): ReactElement {
  const Button = context.component<TabButtonProps>("ui.button");
  const active = item.key === props.activeKey;
  const closable = props.tabs.length > 1;
  const close = () => {
    props.onClose(item.key);
  };
  const auxiliary = (event: MouseEvent) => {
    if (event.button === 1 && closable) close();
  };
  const trigger = {
    onClick: () => {
      props.onActivate(item.key);
    },
    onAuxClick: auxiliary,
    "aria-selected": active,
    tabIndex: active ? 0 : -1,
  };
  return (
    <div
      className={cn(
        "flex min-w-28 max-w-[220px] shrink-0 items-center rounded-t-md border border-b-0",
        active ? "border-line bg-page text-ink" : "border-transparent text-secondary hover:bg-[var(--surface-hover)]",
      )}
    >
      <Button variant="ghost" size="sm" role="tab" className="min-w-0 grow justify-start" {...trigger}>
        <span className="truncate">{item.title}</span>
      </Button>
      {closable ? <CloseTab context={context} label={props.closeLabel(item.title)} onClose={close} /> : null}
    </div>
  );
}

export default function PageTabs({ context, props }: UiReactComponentProps<PageTabsProps>): ReactElement | null {
  const list = useRef<HTMLDivElement>(null);
  if (!props?.tabs.length) return null;
  const select = (event: KeyboardEvent) => {
    const elements = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
    const index = elements.findIndex((item) => item === event.target);
    if (index < 0) return;
    const next = keyboardIndex(event, index, props.tabs.length);
    if (next === undefined) return;
    const tab = props.tabs[next];
    if (!tab) return;
    event.preventDefault();
    props.onActivate(tab.key);
    elements[next]?.focus();
  };
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={props.label}
      onKeyDown={select}
      className="flex min-h-[38px] items-end gap-1 overflow-x-auto border-b border-line bg-chrome px-3 pt-1.5 wide:px-[27px]"
    >
      {props.tabs.map((item) => (
        <Tab key={item.key} context={context} item={item} props={props} />
      ))}
    </div>
  );
}
