import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  DEFAULT_COLLECTION_VIEW,
  type UiButtonProps,
  type UiComponentContext,
  type UiInputProps,
  type UiPluginDirectoryItem,
  type UiPluginDirectoryProps,
  type UiSegmentedChoiceProps,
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
    <Button
      href={href}
      variant="link"
      size="content"
      aria-label={label}
      className="tabular-nums !no-underline hover:!underline hover:underline-offset-2"
    >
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

function ServiceFilter({ context, state }: { readonly context: UiComponentContext; readonly state: CatalogState }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={state.showingService}
      data-testid="catalog-service"
      className="h-[var(--control-page)]"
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
      className="w-full min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1"
      onChange={(event) => {
        state.setQuery(event.target.value);
      }}
    />
  );
}

export function CatalogFilters({
  context,
  state,
  showServiceFilter,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
  readonly showServiceFilter: boolean;
}): ReactElement {
  const SegmentedChoice = context.component<UiSegmentedChoiceProps>("ui.segmented-choice");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5">
      <SegmentedChoice
        label={t("status-label")}
        testId="catalog-status"
        className="max-w-full [&_.dg-seg-options]:h-[var(--control-page)] [&_.dg-seg-options]:w-fit [&_button]:px-2 [&_button]:text-small"
        value={state.selected}
        options={state.statuses.map((value) => ({ value, label: statusLabel(value) }))}
        onChange={state.pickStatus}
      />
      {showServiceFilter ? <ServiceFilter context={context} state={state} /> : null}
      <CatalogSummary context={context} summary={formatAreaCounts(state.visible)} />
    </div>
  );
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
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5">
      <CatalogSearch context={context} state={state} />
      <CatalogFilters context={context} state={state} showServiceFilter={showServiceFilter} />
    </div>
  );
}
