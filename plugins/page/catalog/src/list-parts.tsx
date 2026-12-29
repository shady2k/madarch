import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  DEFAULT_COLLECTION_VIEW,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiInputProps,
  type UiPluginDirectoryItem,
  type UiPluginDirectoryProps,
  type UiTabsProps,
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
    <Button href={href} variant="link" underline="hover" size="content" aria-label={label} className="tabular-nums">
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
  const aboutHref = catalogTypeLocation(p.context.pages, entry.listOp)?.typeHref;
  const enabled = entry.enabled ? enabledItem(p, entry, aboutHref) : {};
  return {
    id: entry.listOp,
    label: entry.label,
    description: entry.about,
    testId: `catalog-row-${entry.prefix}`,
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
      metaLabel={t("column-records")}
      columns={{
        type: t("column-type"),
        description: t("column-description"),
        meta: t("column-records"),
        enabled: t("column-enabled"),
      }}
      hideAbout
      plainLinks
      detailsOnRequest
      onChange={(op, enabled) => {
        const entry = p.entries.find((item) => item.listOp === op);
        if (entry) p.update.change(entry.pluginId, enabled);
      }}
      emptyMessage={t("empty")}
    />
  );
}

export function CatalogServiceFilter({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={state.showingService}
      data-testid="catalog-service"
      className="h-[var(--control-page)] shrink-0 whitespace-nowrap min-[1180px]:w-full min-[1180px]:justify-start"
      onClick={state.toggleService}
    >
      {t("service-types")}
    </Button>
  );
}

const statusLabel = (value: string) =>
  t(value === "active" ? "status-active" : value === "available" ? "status-available" : "status-all");

export function CatalogSummary({
  context,
  summary,
}: {
  readonly context: UiComponentContext;
  readonly summary: string;
}): ReactElement {
  const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
  return (
    <Message
      kind="count"
      text={summary}
      className="shrink-0 whitespace-nowrap tabular-nums text-small text-secondary"
      testId="catalog-summary"
    />
  );
}

export function CatalogSearch({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Input
      type="search"
      aria-label={t("search-placeholder")}
      placeholder={t("search-placeholder")}
      value={state.query}
      className="w-full min-w-0 min-[640px]:flex-1 min-[1180px]:max-w-[460px]"
      onChange={(event) => {
        state.setQuery(event.target.value);
      }}
    />
  );
}

export function CatalogStatusTabs({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
}): ReactElement {
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  return (
    <Tabs
      label={t("status-label")}
      testId="catalog-status"
      activeId={state.selected}
      fullWidth
      className="w-full shrink-0 min-[1180px]:w-auto"
      items={state.statuses.map((value) => ({ id: value, label: statusLabel(value) }))}
      onSelect={state.pickStatus}
    />
  );
}

export function CatalogViewModeTabs({
  context,
  state,
  fullWidth,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly fullWidth?: boolean;
}): ReactElement {
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  return (
    <Tabs
      label={t("view-mode-label")}
      testId="catalog-view-mode"
      activeId={state.viewMode}
      {...(fullWidth ? { fullWidth: true, className: "w-full" } : {})}
      items={[
        { id: "list", label: t("view-list") },
        { id: "schema", label: t("view-schema") },
      ]}
      onSelect={(value) => {
        if (value === "list" || value === "schema") state.setViewMode(value);
      }}
    />
  );
}

export function CatalogToolbar({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-3 min-[1180px]:flex-row min-[1180px]:items-center min-[1180px]:justify-between min-[1180px]:gap-4">
      <div className="flex min-w-0 flex-col gap-1.5 min-[640px]:flex-row min-[640px]:items-center min-[640px]:gap-2.5 min-[1180px]:flex-1">
        <CatalogSearch context={context} state={state} />
        <CatalogSummary context={context} summary={formatAreaCounts(state.visible)} />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <CatalogStatusTabs context={context} state={state} />
      </div>
    </div>
  );
}
