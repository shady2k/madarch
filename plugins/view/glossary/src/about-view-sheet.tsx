import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext, UiSheetProps } from "@madarch/contract-ui";
import { ownerFieldLabel, t, type FieldOwner } from "./messages.ts";
import { statusLabel, type GlossarySchema } from "./model.ts";
import type { GlossaryViewMode } from "./toolbar.tsx";

export type GlossaryAboutViewProps = {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onReturnFocus?: () => HTMLElement | null;
  readonly onOpenAboutType: () => void;
  readonly context: UiComponentContext;
  readonly view: GlossaryViewMode;
  readonly explicitView: boolean;
  readonly query: string;
  readonly statusFilter: string;
  readonly shown: number;
  readonly total: number;
  readonly onView: (v: GlossaryViewMode) => void;
  readonly onResetFilters: () => void;
  readonly fields?: GlossarySchema["fields"] | undefined;
  readonly descriptor?: FieldOwner | undefined;
};

const VIEWS: readonly GlossaryViewMode[] = ["list", "board"];
const viewLabel = (view: GlossaryViewMode): string => (view === "board" ? t("view-board") : t("view-list"));
const fieldsText = (p: Pick<GlossaryAboutViewProps, "fields" | "descriptor">): string =>
  p.fields?.length ? p.fields.map(([name]) => ownerFieldLabel(name, p.descriptor)).join(", ") : t("no-fields");

function filterSummary(query: string, statusFilter: string, descriptor?: FieldOwner): readonly string[] {
  return [
    query.trim() ? t("about-view-filter-query", { query: query.trim() }) : "",
    statusFilter ? t("about-view-filter-status", { status: statusLabel(statusFilter, descriptor) }) : "",
  ].filter(Boolean);
}

function ViewSwitchRow(p: Pick<GlossaryAboutViewProps, "context" | "view" | "onView">): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="about-view-switcher">
      {VIEWS.map((id) => (
        <Button
          key={id}
          type="button"
          variant={id === p.view ? "default" : "outline"}
          size="sm"
          aria-pressed={id === p.view}
          data-testid={"about-view-switch-" + id}
          onClick={() => {
            p.onView(id);
          }}
        >
          {viewLabel(id)}
        </Button>
      ))}
    </div>
  );
}

function AboutViewSummary(p: GlossaryAboutViewProps): ReactElement {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const base = p.explicitView
    ? t("about-view-reason-url", { view: viewLabel(p.view) })
    : t("about-view-reason-default");
  return (
    <div className="flex flex-col gap-2 border-b border-line pb-3" data-testid="about-view-summary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-ink">{t("about-view-selected")}:</span>
          <Badge variant="arch" status>
            {viewLabel(p.view)}
          </Badge>
        </div>
        <span className="text-body font-semibold text-ink tabular-nums" data-testid="about-view-count">
          {t("count-filtered", { shown: p.shown, total: p.total })}
        </span>
      </div>
      <p className="m-0 text-small text-secondary" data-testid="about-view-reason">
        <span className="font-medium text-ink">{t("about-view-reason-label")}: </span>
        {base + ". " + t("about-view-cap-board") + "."}
      </p>
      <ViewSwitchRow context={p.context} view={p.view} onView={p.onView} />
    </div>
  );
}

function AboutViewDetails(p: GlossaryAboutViewProps): ReactElement {
  const DefinitionList = p.context.component("ui.definition-list");
  const [Button, filters] = [
    p.context.component<UiButtonProps>("ui.button"),
    filterSummary(p.query, p.statusFilter, p.descriptor),
  ];
  const order = p.view === "board" ? t("about-view-order-board") : t("about-view-order-list");
  const items = [
    { id: "source", label: t("about-view-source"), value: t("title") },
    { id: "filters", label: t("about-view-filters"), value: filters.join(" · ") || t("about-view-filters-none") },
    { id: "order", label: t("about-view-order"), value: order },
    { id: "fields", label: t("about-view-fields"), value: fieldsText(p) },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <DefinitionList items={items} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          fit
          data-testid="about-view-about-type"
          onClick={() => {
            p.onClose();
            p.onOpenAboutType();
          }}
        >
          {t("about-type")}
        </Button>
        {filters.length > 0 ? (
          <Button variant="outline" size="sm" fit data-testid="about-view-reset-filters" onClick={p.onResetFilters}>
            {t("reset-filter")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function GlossaryAboutViewSheet(p: GlossaryAboutViewProps): ReactElement {
  const Sheet = p.context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open={p.open}
      side="right"
      variant="detail"
      title={t("about-view")}
      closeLabel={t("close")}
      showCloseLabel
      className="about-view-sheet sheet-overlay-subtle sm:!w-[min(420px,_92vw)]"
      onCloseAutoFocus={(event) => {
        const target = p.onReturnFocus?.();
        if (!target?.isConnected) return;
        event.preventDefault();
        target.focus();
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
