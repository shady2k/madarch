import type { ReactElement } from "react";
import { enumLabel } from "@madarch/contract-i18n";
import type { UiBadgeProps, UiButtonProps, UiComponentContext, UiSheetProps } from "@madarch/contract-ui";
import { AboutViewActions, AboutViewStatusSection } from "./about-view-status.tsx";
import { fieldLabel } from "./detail-data.ts";
import { t } from "./messages.ts";
import { restoreSheetFocus, type Projection } from "./projection-state.ts";
import type { FilterState, ResolvedCollection } from "./use-collection.ts";

export interface AboutViewProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onReturnFocus?: () => HTMLElement | null;
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
  readonly filter: FilterState;
  readonly rows?: readonly Record<string, unknown>[] | null;
  readonly shown: number | null;
  readonly total: number | null;
  readonly onResetFilter: () => void;
  readonly onOpenAboutType?: () => void;
}

const viewLabels = () => ({ list: t("list"), board: t("board"), tree: t("tree"), treemap: t("treemap") });

function viewReason(target: ResolvedCollection, p: Projection): string {
  const labels = viewLabels();
  const base = p.explicitView ? t("about-view-reason-url", { view: labels[p.view] }) : t("about-view-reason-default");
  const extra = capabilityNote(target, p);
  return extra ? `${base}. ${extra}.` : base;
}

function capabilityNote(target: ResolvedCollection, p: Projection): string {
  if (p.view === "board" && p.column) return t("about-view-cap-board", { field: fieldLabel(target, p.column) });
  if (p.view === "tree") return t("about-view-cap-tree");
  if (p.view === "treemap") return t("about-view-cap-treemap");
  return p.column ? t("about-view-cap-board", { field: fieldLabel(target, p.column) }) : "";
}

function orderLabel(target: ResolvedCollection, p: Projection): string {
  if (p.view === "board") return t("about-view-order-board", { field: fieldLabel(target, p.column || "status") });
  if (p.view === "tree") return t("about-view-order-tree");
  if (p.view === "treemap") return t("about-view-order-treemap", { measure: measureLabel(p.measure) });
  return t("about-view-order-list");
}

const measureLabel = (name: string) => (name === "lines" ? t("lines") : name === "bytes" ? t("bytes") : name);

function filterSummary(target: ResolvedCollection, filter: FilterState, related: string): readonly string[] {
  const parts: string[] = [];
  if (filter.query.trim()) parts.push(t("about-view-filter-query", { query: filter.query.trim() }));
  for (const [key, value] of Object.entries(filter.facets)) {
    if (!value) continue;
    const translated = enumLabel(target.prefix, target.metadata.locales, value);
    parts.push(`${fieldLabel(target, key)}: ${translated}`);
  }
  if (related) parts.push(t("about-view-filter-related", { id: related }));
  return parts;
}

function ViewSwitchRow({
  context,
  projection: p,
}: Pick<AboutViewProps, "context" | "projection">): ReactElement | null {
  if (p.views.length < 2) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  const labels = viewLabels();
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="about-view-switcher">
      {p.views.map((id) => (
        <Button
          key={id}
          type="button"
          variant={id === p.view ? "default" : "outline"}
          size="sm"
          aria-pressed={id === p.view}
          data-testid={`about-view-switch-${id}`}
          onClick={() => {
            p.change("view", id);
          }}
        >
          {labels[id]}
        </Button>
      ))}
    </div>
  );
}

function AboutViewSummary(p: AboutViewProps): ReactElement {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const labels = viewLabels();
  const countText =
    p.shown !== null && p.total !== null ? t("about-view-count", { shown: p.shown, total: p.total }) : t("loading");
  return (
    <div className="flex flex-col gap-2 border-b border-line pb-3" data-testid="about-view-summary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-ink">{t("about-view-selected")}:</span>
          <Badge variant="arch" status>
            {labels[p.projection.view]}
          </Badge>
        </div>
        <span className="text-body font-semibold text-ink tabular-nums" data-testid="about-view-count">
          {countText}
        </span>
      </div>
      <p className="m-0 text-small text-secondary" data-testid="about-view-reason">
        <span className="font-medium text-ink">{t("about-view-reason-label")}: </span>
        {viewReason(p.target, p.projection)}
      </p>
      <ViewSwitchRow context={p.context} projection={p.projection} />
    </div>
  );
}

function AboutViewDetails(p: AboutViewProps): ReactElement {
  const DefinitionList = p.context.component("ui.definition-list");
  const filters = filterSummary(p.target, p.filter, p.projection.related);
  const fields = p.target.metadata.columns.map((col) => fieldLabel(p.target, col)).join(", ");
  const source = p.target.metadata.label;
  const items = [
    { id: "source", label: t("about-view-source"), value: source },
    {
      id: "filters",
      label: t("about-view-filters"),
      value: filters.length ? filters.join(" · ") : t("about-view-filters-none"),
    },
    { id: "order", label: t("about-view-order"), value: orderLabel(p.target, p.projection) },
    { id: "fields", label: t("about-view-fields"), value: fields },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <DefinitionList items={items} />
      <AboutViewStatusSection
        context={p.context}
        target={p.target}
        projection={p.projection}
        {...(p.rows === undefined ? {} : { rows: p.rows })}
      />
      <AboutViewActions
        context={p.context}
        target={p.target}
        hasFilters={filters.length > 0}
        onResetFilter={p.onResetFilter}
        onClose={p.onClose}
        {...(p.onOpenAboutType ? { onOpenAboutType: p.onOpenAboutType } : {})}
      />
    </div>
  );
}

export function AboutViewSheet(p: AboutViewProps): ReactElement {
  const Sheet = p.context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open={p.open}
      side="right"
      variant="detail"
      title={t("about-view")}
      closeLabel={t("about-view-close")}
      showCloseLabel
      className="about-view-sheet sheet-overlay-subtle sm:!w-[min(420px,_92vw)]"
      onCloseAutoFocus={(event) => {
        restoreSheetFocus(event, p.onReturnFocus);
      }}
      onOpenChange={(open) => {
        if (!open) p.onClose();
      }}
    >
      <div className="flex min-w-0 flex-col gap-3" data-testid="about-view-panel">
        <AboutViewSummary {...p} />
        <AboutViewDetails {...p} />
      </div>
    </Sheet>
  );
}
