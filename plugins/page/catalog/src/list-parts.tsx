import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  DEFAULT_COLLECTION_VIEW,
  type UiButtonProps,
  type UiCollectionActionItem,
  type UiCollectionActionsProps,
  type UiCollectionMessageProps,
  type UiCollectionToolsProps,
  type UiComponentContext,
  type UiComponentType,
  type UiDropdownMenuProps,
  type UiInputProps,
  type UiPluginDirectoryItem,
  type UiPluginDirectoryProps,
  type UiTextProps,
  type UiTooltipProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { entryHref, formatAreaCounts, type CatalogEntry } from "./model.ts";
import { switchProps, type loadPlugins } from "./plugins.ts";
import type { CatalogState, usePluginUpdate } from "./state.ts";

interface DirectoryProps {
  readonly context: UiComponentContext;
  readonly entries: readonly CatalogEntry[];
  readonly plugins: Awaited<ReturnType<typeof loadPlugins>>;
  readonly admin: boolean;
  readonly onInspect: (entry: CatalogEntry) => void;
  readonly update: ReturnType<typeof usePluginUpdate>;
}

function entryCount(context: UiComponentContext, entry: CatalogEntry): ReactElement | null {
  if (entry.count === undefined) return null;
  const count = String(entry.count);
  const href = entryHref(entry);
  const label = t("open-count-records", { count: entry.count });
  const Tooltip = context.component<UiTooltipProps>("ui.tooltip");
  const Button = context.component<UiButtonProps>("ui.button");
  const control = href ? (
    <Button href={href} variant="link" size="content" aria-label={label} className="tabular-nums">
      {count}
    </Button>
  ) : (
    <span className="tabular-nums text-secondary">{count}</span>
  );
  return (
    <Tooltip content={label} testId={`catalog-count-${entry.prefix}`}>
      {control}
    </Tooltip>
  );
}

function entryPin(context: UiComponentContext, entry: CatalogEntry): ReactElement | null {
  const Pin = context.hasReactComponent?.("nav.sidebar.pin") ? context.component("nav.sidebar.pin") : undefined;
  return entry.queryHref && !entry.pageId && Pin ? (
    <Pin operation={entry.listOp} view={DEFAULT_COLLECTION_VIEW} label={entry.label} />
  ) : null;
}

function entryAbout(p: DirectoryProps, entry: CatalogEntry, aboutHref: string | undefined) {
  if (aboutHref) return { aboutHref };
  return {
    onAbout: () => {
      p.onInspect(entry);
    },
  };
}

function enabledItem(p: DirectoryProps, entry: CatalogEntry, aboutHref: string | undefined) {
  const pin = entryPin(p.context, entry);
  return {
    ...entryAbout(p, entry, aboutHref),
    meta: entryCount(p.context, entry),
    ...(pin ? { pin } : {}),
  };
}

function directoryItem(
  p: DirectoryProps,
  entry: CatalogEntry,
  labels: ReadonlyMap<string, string>,
): UiPluginDirectoryItem {
  const plugin = p.plugins.get(entry.pluginId);
  const href = entryHref(entry);
  const aboutHref = catalogTypeLocation(p.context.pages, entry.listOp)?.typeHref;
  const enabled = entry.enabled ? enabledItem(p, entry, aboutHref) : {};
  return {
    id: entry.listOp,
    label: entry.label,
    description: entry.about,
    testId: `catalog-row-${entry.prefix}`,
    ...(href ? { href } : {}),
    ...enabled,
    ...(p.admin && plugin?.entity ? switchProps(plugin, entry.enabled, p.update.pending !== "", labels) : {}),
  };
}

export function CatalogDirectory(p: DirectoryProps): ReactElement {
  const Directory = p.context.component<UiPluginDirectoryProps>("ui.plugin-directory");
  const labels = new Map([...p.plugins.values()].map((plugin) => [plugin.id, plugin.title]));
  for (const entry of p.entries) labels.set(entry.pluginId, entry.label);
  return (
    <Directory
      groups={[{ id: "catalog", items: p.entries.map((entry) => directoryItem(p, entry, labels)) }]}
      metaLabel={t("records")}
      onChange={(op, enabled) => {
        const entry = p.entries.find((item) => item.listOp === op);
        if (entry) p.update.change(entry.pluginId, enabled);
      }}
      emptyMessage={t("empty")}
    />
  );
}

function ServiceFilter({ context, state }: { readonly context: UiComponentContext; readonly state: CatalogState }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={state.showingService}
      data-testid="catalog-service"
      onClick={state.toggleService}
    >
      {t("service-types")}
    </Button>
  );
}

const statusLabel = (value: string) =>
  t(value === "active" ? "status-active" : value === "available" ? "status-available" : "status-all");

function CatalogSummary({
  context,
  summary,
}: {
  readonly context: UiComponentContext;
  readonly summary: string;
}): ReactElement {
  const Text = context.hasReactComponent?.("ui.text") ? context.component<UiTextProps>("ui.text") : undefined;
  if (Text)
    return (
      <Text size="small" tone="secondary" tabular pushed className="whitespace-nowrap" data-testid="catalog-summary">
        {summary}
      </Text>
    );
  return (
    <span className="ml-auto whitespace-nowrap tabular-nums text-small text-secondary" data-testid="catalog-summary">
      {summary}
    </span>
  );
}

function serviceAction(state: CatalogState): UiCollectionActionItem {
  return {
    id: "service",
    label: t("service-types"),
    variant: "outline",
    size: "sm",
    pressed: state.showingService,
    testId: "catalog-service",
    onClick: state.toggleService,
  };
}

function StatusDropdown({ context, state }: { readonly context: UiComponentContext; readonly state: CatalogState }) {
  const Dropdown = context.component<UiDropdownMenuProps>("ui.dropdown-menu");
  return (
    <Dropdown
      label={t("status-label")}
      labelled
      testId="catalog-status"
      value={state.selected}
      items={state.statuses.map((value) => ({ id: value, label: statusLabel(value) }))}
      onSelect={state.pickStatus}
    />
  );
}

function serviceNode(
  context: UiComponentContext,
  state: CatalogState,
  show: boolean,
  Actions: UiComponentType<UiCollectionActionsProps> | undefined,
): ReactElement | null {
  if (!show) return null;
  if (Actions) return <Actions actions={[serviceAction(state)]} />;
  return <ServiceFilter context={context} state={state} />;
}

function summaryNode(
  context: UiComponentContext,
  Message: UiComponentType<UiCollectionMessageProps> | undefined,
  summary: string,
): ReactElement {
  if (!Message) return <CatalogSummary context={context} summary={summary} />;
  return (
    <Message
      kind="count"
      text={summary}
      className="ml-auto whitespace-nowrap text-small text-secondary"
      testId="catalog-summary"
    />
  );
}

function toolbarActions(
  serviceNode: ReactElement | null,
  message: ReactElement | undefined,
  summary: ReactElement | undefined,
) {
  return (
    <>
      {serviceNode}
      {message ? null : summary}
    </>
  );
}

function CatalogToolbarLegacy(p: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly showServiceFilter: boolean;
  readonly Actions: UiComponentType<UiCollectionActionsProps> | undefined;
  readonly summary: string;
}): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5">
      <Input
        type="search"
        aria-label={t("search-placeholder")}
        placeholder={t("search-placeholder")}
        value={p.state.query}
        className="w-full min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1"
        onChange={(event) => {
          p.state.setQuery(event.target.value);
        }}
      />
      <StatusDropdown context={p.context} state={p.state} />
      {serviceNode(p.context, p.state, p.showServiceFilter, p.Actions)}
      <CatalogSummary context={p.context} summary={p.summary} />
    </div>
  );
}

function CatalogToolsBar(p: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly showServiceFilter: boolean;
  readonly Tools: UiComponentType<UiCollectionToolsProps>;
  readonly Actions: UiComponentType<UiCollectionActionsProps> | undefined;
  readonly Message: UiComponentType<UiCollectionMessageProps> | undefined;
}): ReactElement {
  const summary = formatAreaCounts(p.state.visible);
  const service = serviceNode(p.context, p.state, p.showServiceFilter, p.Actions);
  const messageNode = p.Message ? summaryNode(p.context, p.Message, summary) : undefined;
  const fallbackSummary = p.Message ? undefined : summaryNode(p.context, undefined, summary);
  const Tools = p.Tools;
  return (
    <Tools
      search={p.state.query}
      onSearch={p.state.setQuery}
      searchLabel={t("search-placeholder")}
      searchPlaceholder={t("search-placeholder")}
      inputClassName="w-full min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1"
      filters={<StatusDropdown context={p.context} state={p.state} />}
      actions={toolbarActions(service, messageNode, fallbackSummary)}
      {...(messageNode ? { message: messageNode } : {})}
    />
  );
}

interface ToolParts {
  readonly Tools: UiComponentType<UiCollectionToolsProps> | undefined;
  readonly Actions: UiComponentType<UiCollectionActionsProps> | undefined;
  readonly Message: UiComponentType<UiCollectionMessageProps> | undefined;
}

function resolveToolParts(context: UiComponentContext): ToolParts {
  const Tools = context.hasReactComponent?.("ui.collection-tools")
    ? context.component<UiCollectionToolsProps>("ui.collection-tools")
    : undefined;
  const Actions = context.hasReactComponent?.("ui.collection-actions")
    ? context.component<UiCollectionActionsProps>("ui.collection-actions")
    : undefined;
  const Message = context.hasReactComponent?.("ui.collection-message")
    ? context.component<UiCollectionMessageProps>("ui.collection-message")
    : undefined;
  return { Tools, Actions, Message };
}

export function CatalogToolbar({
  context,
  state,
  showServiceFilter,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly showServiceFilter: boolean;
}): ReactElement {
  const { Tools, Actions, Message } = resolveToolParts(context);
  const summary = formatAreaCounts(state.visible);
  if (!Tools) {
    return (
      <CatalogToolbarLegacy
        context={context}
        state={state}
        showServiceFilter={showServiceFilter}
        Actions={Actions}
        summary={summary}
      />
    );
  }
  return (
    <CatalogToolsBar
      context={context}
      state={state}
      showServiceFilter={showServiceFilter}
      Tools={Tools}
      Actions={Actions}
      Message={Message}
    />
  );
}
