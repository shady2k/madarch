import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiCollectionActionItem,
  type UiCollectionActionsProps,
  type UiCollectionEntryProps,
  type UiCollectionMessageKind,
  type UiCollectionMessageProps,
  type UiCollectionToolsProps,
  type UiComponentContext,
  type UiInputProps,
  type UiRecordPickerItem,
  type UiRecordPickerProps,
  type UiReactComponentProps,
  type UiSegmentedChoiceProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type PickerView = NonNullable<UiRecordPickerProps["views"]>[number];
type PickerPage = NonNullable<UiRecordPickerProps["page"]> & { readonly total: number };

function has(context: UiComponentContext, id: string): boolean {
  return context.hasReactComponent?.(id) === true;
}

interface ViewState {
  readonly views: readonly PickerView[];
  readonly value: string;
  readonly label: string;
}

function viewStateOf(raw: UiRecordPickerProps): ViewState {
  const views = raw.views ?? [];
  return { views, value: raw.view ?? views[0]?.id ?? "", label: raw.viewLabel ?? t("views") };
}

function SegmentedViews({
  context,
  raw,
  state,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly state: ViewState;
}): ReactElement {
  const SegmentedChoice = context.component<UiSegmentedChoiceProps>("ui.segmented-choice");
  return (
    <SegmentedChoice
      label={state.label}
      value={state.value}
      options={state.views.map((view) => ({ value: view.id, label: view.label }))}
      onChange={(next) => {
        raw.onViewChange?.(next);
      }}
    />
  );
}

function ActionViews({
  context,
  raw,
  state,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly state: ViewState;
}): ReactElement {
  const Actions = context.component<UiCollectionActionsProps>("ui.collection-actions");
  const actions: UiCollectionActionItem[] = state.views.map((view) => ({
    id: view.id,
    label: view.label,
    variant: view.id === state.value ? "default" : "outline",
    pressed: view.id === state.value,
    onClick: () => {
      raw.onViewChange?.(view.id);
    },
  }));
  return <Actions label={state.label} actions={actions} />;
}

function ButtonViews({
  context,
  raw,
  state,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly state: ViewState;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div role="group" aria-label={state.label} className="flex flex-wrap items-center gap-1.5">
      {state.views.map((view) => {
        const active = view.id === state.value;
        return (
          <Button
            key={view.id}
            type="button"
            variant={active ? "default" : "outline"}
            size="sm"
            aria-pressed={active}
            onClick={() => {
              raw.onViewChange?.(view.id);
            }}
          >
            {view.label}
          </Button>
        );
      })}
    </div>
  );
}

function ViewSwitch({ context, raw }: { readonly context: UiComponentContext; readonly raw: UiRecordPickerProps }) {
  const state = viewStateOf(raw);
  if (!state.views.length) return null;
  if (has(context, "ui.segmented-choice")) return <SegmentedViews context={context} raw={raw} state={state} />;
  if (has(context, "ui.collection-actions")) return <ActionViews context={context} raw={raw} state={state} />;
  return <ButtonViews context={context} raw={raw} state={state} />;
}

function TotalMessage({
  context,
  text,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly text: string;
  readonly testId: string;
}): ReactElement {
  if (has(context, "ui.collection-message")) {
    const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
    return <Message kind="count" text={text} testId={testId} />;
  }
  return (
    <span className="text-meta text-muted tabular-nums" data-testid={testId}>
      {text}
    </span>
  );
}

function countText(raw: UiRecordPickerProps): string {
  if (typeof raw.total !== "number") return raw.countLabel ?? "";
  if (!raw.countLabel) return String(raw.total);
  return raw.countLabel.replace("{{count}}", String(raw.total)).replace("{{total}}", String(raw.total));
}

function toolsMessage(context: UiComponentContext, raw: UiRecordPickerProps, testId: string): ReactElement | undefined {
  const text = countText(raw);
  if (!text) return undefined;
  return <TotalMessage context={context} text={text} testId={`${testId}-count`} />;
}

function CollectionToolsBar({
  context,
  raw,
  testId,
  views,
  message,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly testId: string;
  readonly views: ReactNode;
  readonly message: ReactElement | undefined;
}): ReactElement {
  const ToolsComponent = context.component<UiCollectionToolsProps>("ui.collection-tools");
  return (
    <ToolsComponent
      search={raw.query ?? ""}
      onSearch={raw.onQueryChange ?? (() => undefined)}
      searchLabel={raw.searchLabel ?? t("search")}
      searchPlaceholder={raw.searchPlaceholder ?? raw.searchLabel ?? t("search")}
      searchTestId={`${testId}-search`}
      filters={views}
      {...(message ? { message } : {})}
    />
  );
}

function ToolsInput({
  context,
  raw,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly testId: string;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Input
      type="search"
      aria-label={raw.searchLabel ?? t("search")}
      placeholder={raw.searchPlaceholder ?? raw.searchLabel ?? t("search")}
      value={raw.query ?? ""}
      className="w-full min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1"
      data-testid={`${testId}-search`}
      onChange={(event) => {
        raw.onQueryChange?.(event.target.value);
      }}
    />
  );
}

function FallbackToolsBar({
  context,
  raw,
  testId,
  views,
  message,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly testId: string;
  readonly views: ReactNode;
  readonly message: ReactElement | undefined;
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5">
      <ToolsInput context={context} raw={raw} testId={testId} />
      {views}
      {message}
    </div>
  );
}

function Tools({
  context,
  raw,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly testId: string;
}): ReactElement | null {
  const views = <ViewSwitch context={context} raw={raw} />;
  const message = toolsMessage(context, raw, testId);
  if (!raw.onQueryChange) {
    if (!message && !(raw.views ?? []).length) return null;
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        {views}
        {message}
      </div>
    );
  }
  if (has(context, "ui.collection-tools")) {
    return <CollectionToolsBar context={context} raw={raw} testId={testId} views={views} message={message} />;
  }
  return <FallbackToolsBar context={context} raw={raw} testId={testId} views={views} message={message} />;
}

function currentActionItem(raw: UiRecordPickerProps): UiCollectionActionItem {
  return {
    id: "current",
    label: raw.currentLabel ?? t("current"),
    variant: "outline",
    size: "sm",
    testId: "record-picker-current",
    ...(raw.currentHref ? { href: raw.currentHref } : {}),
    ...(raw.onCurrent ? { onClick: raw.onCurrent } : {}),
  };
}

function CurrentFallback({
  context,
  raw,
  label,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly label: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  if (raw.currentHref) {
    return (
      <Button href={raw.currentHref} variant="outline" size="sm" data-testid="record-picker-current">
        {label}
      </Button>
    );
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="record-picker-current"
      {...(raw.onCurrent ? { onClick: raw.onCurrent } : {})}
    >
      {label}
    </Button>
  );
}

function CurrentAction({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
}): ReactElement | null {
  if (!raw.currentHref && !raw.onCurrent) return null;
  const label = raw.currentLabel ?? t("current");
  if (has(context, "ui.collection-actions")) {
    const Actions = context.component<UiCollectionActionsProps>("ui.collection-actions");
    return <Actions align="end" actions={[currentActionItem(raw)]} />;
  }
  return <CurrentFallback context={context} raw={raw} label={label} />;
}

interface EmptyState {
  readonly loading: boolean;
  readonly kind: UiCollectionMessageKind;
  readonly text: string;
  readonly testId: string;
}

function emptyStateOf(raw: UiRecordPickerProps, testId: string): EmptyState {
  const loading = raw.loading === true;
  const suffix = loading ? "loading" : "empty";
  const text = loading ? (raw.loadingText ?? t("loading")) : (raw.emptyText ?? t("empty"));
  const kind: UiCollectionMessageKind = loading ? "message" : raw.query ? "filter" : "empty";
  return { loading, kind, text, testId: `${testId}-${suffix}` };
}

function EmptyOrLoading({
  context,
  raw,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly testId: string;
}): ReactElement {
  const state = emptyStateOf(raw, testId);
  if (has(context, "ui.collection-message")) {
    const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
    return <Message kind={state.kind} text={state.text} testId={state.testId} />;
  }
  return (
    <p className="m-0 text-small text-muted" data-testid={state.testId}>
      {state.text}
    </p>
  );
}

function itemMetaProps(item: UiRecordPickerItem): Partial<UiCollectionEntryProps> {
  return {
    ...(item.description ? { description: item.description } : {}),
    ...(item.context ? { context: item.context } : {}),
    ...(item.source !== undefined ? { source: item.source } : {}),
    ...(item.meta !== undefined ? { meta: item.meta } : {}),
    ...(item.stage ? { stage: item.stage } : {}),
    ...(item.stageLabel ? { stageLabel: item.stageLabel } : {}),
  };
}

function itemHandlerProps(
  raw: UiRecordPickerProps,
  item: UiRecordPickerItem,
  disabled: boolean,
): Pick<UiCollectionEntryProps, "onSelect" | "onOpen"> {
  if (disabled) return {};
  return {
    ...(raw.onSelect
      ? {
          onSelect: () => {
            raw.onSelect?.(item.id);
          },
        }
      : {}),
    ...(raw.onOpen
      ? {
          onOpen: () => {
            raw.onOpen?.(item.id);
          },
        }
      : {}),
  };
}

function entryPropsOf(
  raw: UiRecordPickerProps,
  item: UiRecordPickerItem,
  selected: boolean,
  testId: string,
): UiCollectionEntryProps {
  const disabled = item.disabled === true || raw.loading === true;
  return {
    id: `${testId}-item-${item.id}`,
    label: item.label,
    selected,
    disabled,
    role: "option",
    testId: `${testId}-item`,
    ...itemMetaProps(item),
    ...itemHandlerProps(raw, item, disabled),
  };
}

function fallbackKeyDown(raw: UiRecordPickerProps, item: UiRecordPickerItem, key: string): void {
  if (item.disabled || raw.loading) return;
  if (key === "Enter") (raw.onOpen ?? raw.onSelect)?.(item.id);
  else if (key === " ") raw.onSelect?.(item.id);
}

function PickerItemFallback({
  raw,
  item,
  selected,
  testId,
}: {
  readonly raw: UiRecordPickerProps;
  readonly item: UiRecordPickerItem;
  readonly selected: boolean;
  readonly testId: string;
}): ReactElement {
  const disabled = item.disabled === true || raw.loading === true;
  return (
    <div
      id={`${testId}-item-${item.id}`}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      data-testid={`${testId}-item`}
      className={cn(
        "flex flex-col gap-0.5 px-2 py-1.5",
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-[var(--surface-hover)]",
      )}
      onClick={() => {
        if (!disabled) raw.onSelect?.(item.id);
      }}
      onKeyDown={(event) => {
        fallbackKeyDown(raw, item, event.key);
      }}
    >
      <span className="font-medium text-ink">{item.label}</span>
      {item.description ? <span className="text-small text-secondary">{item.description}</span> : null}
    </div>
  );
}

function PickerItem({
  context,
  raw,
  item,
  selected,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly item: UiRecordPickerItem;
  readonly selected: boolean;
  readonly testId: string;
}): ReactElement {
  if (has(context, "ui.collection-entry")) {
    const Entry = context.component<UiCollectionEntryProps>("ui.collection-entry");
    return <Entry {...entryPropsOf(raw, item, selected, testId)} />;
  }
  return <PickerItemFallback raw={raw} item={item} selected={selected} testId={testId} />;
}

function PickerList({
  context,
  raw,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly testId: string;
}): ReactElement {
  const items = raw.items;
  if (!items.length) return <EmptyOrLoading context={context} raw={raw} testId={testId} />;
  const selected = raw.selectedId ?? raw.value;
  return (
    <div
      role="listbox"
      className="flex flex-col divide-y divide-line border-y border-line"
      data-testid={`${testId}-list`}
    >
      {items.map((item) => (
        <PickerItem
          key={item.id}
          context={context}
          raw={raw}
          item={item}
          selected={item.id === selected}
          testId={testId}
        />
      ))}
    </div>
  );
}

function pagerModel(raw: UiRecordPickerProps): PickerPage | undefined {
  const page = raw.page;
  if (!page || typeof page.total !== "number" || page.total <= page.limit) return undefined;
  return { ...page, total: page.total };
}

function pagerBusy(raw: UiRecordPickerProps, page: PickerPage): boolean {
  return raw.loading === true || page.loading === true;
}

function prevPageAction(raw: UiRecordPickerProps, page: PickerPage, testId: string): UiCollectionActionItem {
  const disabled = pagerBusy(raw, page) || page.offset <= 0;
  const enabled = page.offset > 0 && page.onPage;
  return {
    id: "prev",
    label: raw.prevLabel ?? t("prev"),
    variant: "outline",
    size: "sm",
    disabled,
    testId: `${testId}-prev`,
    ...(enabled
      ? {
          onClick: () => {
            page.onPage?.(Math.max(0, page.offset - page.limit));
          },
        }
      : {}),
  };
}

function nextPageAction(raw: UiRecordPickerProps, page: PickerPage, testId: string): UiCollectionActionItem {
  const disabled = pagerBusy(raw, page) || page.offset + page.limit >= page.total;
  const enabled = page.offset + page.limit < page.total && page.onPage;
  return {
    id: "next",
    label: raw.nextLabel ?? t("next"),
    variant: "outline",
    size: "sm",
    disabled,
    testId: `${testId}-next`,
    ...(enabled
      ? {
          onClick: () => {
            page.onPage?.(page.offset + page.limit);
          },
        }
      : {}),
  };
}

function pagerActions(raw: UiRecordPickerProps, page: PickerPage, testId: string): readonly UiCollectionActionItem[] {
  return [prevPageAction(raw, page, testId), nextPageAction(raw, page, testId)];
}

function pagerInfo(page: PickerPage): string {
  return t("page-info", {
    from: page.offset + 1,
    to: Math.min(page.offset + page.limit, page.total),
    total: page.total,
  });
}

function LegacyPagerButtons({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions: readonly UiCollectionActionItem[];
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex items-center gap-1.5">
      {actions.map((action) => (
        <Button
          key={action.id}
          type="button"
          variant="outline"
          size="sm"
          disabled={action.disabled === true}
          {...(action.testId ? { "data-testid": action.testId } : {})}
          {...(action.onClick ? { onClick: action.onClick } : {})}
        >
          {action.label as ReactNode}
        </Button>
      ))}
    </div>
  );
}

function PickerPagination({
  context,
  raw,
  testId,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordPickerProps;
  readonly testId: string;
}): ReactElement | null {
  const page = pagerModel(raw);
  if (!page) return null;
  const info = pagerInfo(page);
  const actions = pagerActions(raw, page, testId);
  if (has(context, "ui.collection-actions") && has(context, "ui.collection-message")) {
    const Actions = context.component<UiCollectionActionsProps>("ui.collection-actions");
    const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1" data-testid={`${testId}-pagination`}>
        <Message kind="count" text={info} testId={`${testId}-page-info`} />
        <Actions actions={actions} />
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-1" data-testid={`${testId}-pagination`}>
      <span className="text-meta text-muted" data-testid={`${testId}-page-info`}>
        {info}
      </span>
      <LegacyPagerButtons context={context} actions={actions} />
    </div>
  );
}

export default function RecordPicker({ context, props }: UiReactComponentProps<UiRecordPickerProps>): ReactElement {
  const raw = (props ?? context.props) as UiRecordPickerProps;
  const testId = raw.testId ?? raw["data-testid"] ?? "record-picker";
  return (
    <div
      id={raw.id}
      className={cn("flex min-w-0 flex-col gap-2", raw.className)}
      {...(raw.role ? { role: raw.role } : {})}
      {...(raw["aria-label"] ? { "aria-label": raw["aria-label"] } : {})}
      data-testid={testId}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Tools context={context} raw={raw} testId={testId} />
        <CurrentAction context={context} raw={raw} />
      </div>
      <PickerList context={context} raw={raw} testId={testId} />
      <PickerPagination context={context} raw={raw} testId={testId} />
      {raw.children as ReactNode}
    </div>
  );
}
