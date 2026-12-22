import { enumLabel, localization } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { fieldLabel } from "./detail-data.ts";
import { t } from "./messages.ts";
import type { Projection } from "./projection-state.ts";
import type { ResolvedCollection } from "./use-collection.ts";

interface StatusCount {
  readonly value: string;
  readonly label: string;
  readonly count: number;
}

function entityTypeTitle(target: ResolvedCollection): string {
  const locales = target.metadata.locales;
  if (!locales) return target.metadata.label;
  const language = localization()?.language() ?? "en";
  const [base = language] = language.split("-", 1);
  for (const code of [language, base, "en"]) {
    const title = locales[code]?.title;
    if (title) return title;
  }
  return target.metadata.label;
}

function rowFieldValue(row: Record<string, unknown>, fieldName: string): string {
  const raw = row[fieldName];
  return typeof raw === "string" ? raw.trim() : "";
}

function tallyValues(
  rows: readonly Record<string, unknown>[],
  fieldName: string,
  allowed: readonly string[],
): Map<string, number> {
  const counts = new Map<string, number>(allowed.map((value) => [value, 0]));
  for (const row of rows) {
    const key = rowFieldValue(row, fieldName);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

const toStatusCount = (target: ResolvedCollection, value: string, count: number): StatusCount => ({
  value,
  label: value ? enumLabel(target.owner ?? target.prefix, target.metadata.locales, value) : t("unassigned"),
  count,
});

function groupColumn(projection: Projection) {
  return projection.caps.columns.find(({ name }) => name === projection.column) ?? projection.caps.columns[0];
}

function computeCounts(
  target: ResolvedCollection,
  projection: Projection,
  rows: readonly Record<string, unknown>[] | null | undefined,
): { readonly field: string; readonly items: readonly StatusCount[] } | null {
  const col = groupColumn(projection);
  if (!rows?.length || !col) return null;
  const counts = tallyValues(rows, col.name, col.values ?? []);
  const items = [...counts.entries()]
    .filter(([, count]) => count > 0)
    .map(([value, count]) => toStatusCount(target, value, count));
  return items.length ? { field: col.name, items } : null;
}

export function AboutViewStatusSection(p: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
  readonly rows?: readonly Record<string, unknown>[] | null;
}): ReactElement | null {
  const grouped = computeCounts(p.target, p.projection, p.rows);
  if (!grouped) return null;
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-3" data-testid="about-view-status-counts">
      <span className="text-small font-medium text-ink">{fieldLabel(p.target, grouped.field)}</span>
      <div className="flex flex-wrap gap-1.5">
        {grouped.items.map((item) => (
          <Badge
            key={item.value || "unassigned"}
            variant="outline"
            status
            data-testid={`about-view-status-count-${item.value || "unassigned"}`}
          >
            {item.label} <span className="ml-1 tabular-nums text-ink">{String(item.count)}</span>
          </Badge>
        ))}
      </div>
    </div>
  );
}

export function AboutViewActions(p: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly hasFilters: boolean;
  readonly onResetFilter: () => void;
  readonly onClose: () => void;
  readonly onOpenAboutType?: () => void;
}): ReactElement | null {
  if (!p.hasFilters && !p.onOpenAboutType) return null;
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      {p.hasFilters ? (
        <Button variant="outline" size="sm" fit onClick={p.onResetFilter}>
          {t("reset-filter")}
        </Button>
      ) : null}
      {p.onOpenAboutType ? (
        <Button
          variant="outline"
          size="sm"
          fit
          data-testid="about-view-open-type"
          onClick={() => {
            p.onClose();
            p.onOpenAboutType?.();
          }}
        >
          {t("about-view-open-type", { type: entityTypeTitle(p.target) })}
        </Button>
      ) : null}
    </div>
  );
}
