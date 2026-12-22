import type { ReactElement } from "react";
import { enumLabel, localization } from "@madarch/contract-i18n";
import type { UiBadgeProps, UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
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

function rowStatus(row: Record<string, unknown>): string {
  return typeof row.status === "string" ? row.status.trim() : "";
}

function hasStatusField(projection: Projection, rows: readonly Record<string, unknown>[]): boolean {
  if (projection.caps.columns.some(({ name }) => name === "status")) return true;
  return rows.some((row) => Boolean(rowStatus(row)));
}

function tallyStatuses(rows: readonly Record<string, unknown>[], allowed: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>(allowed.map((value) => [value, 0]));
  for (const row of rows) {
    const key = rowStatus(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

const toStatusCount = (target: ResolvedCollection, value: string, count: number): StatusCount => ({
  value,
  label: value ? enumLabel(target.prefix, target.metadata.locales, value) : t("unassigned"),
  count,
});

function computeStatusCounts(
  target: ResolvedCollection,
  projection: Projection,
  rows: readonly Record<string, unknown>[] | null | undefined,
): readonly StatusCount[] {
  if (!rows?.length || !hasStatusField(projection, rows)) return [];
  const statusField = projection.caps.columns.find(({ name }) => name === "status");
  const counts = tallyStatuses(rows, statusField?.values ?? []);
  return [...counts.entries()]
    .filter(([, count]) => count > 0)
    .map(([value, count]) => toStatusCount(target, value, count));
}

export function AboutViewStatusSection(p: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
  readonly rows?: readonly Record<string, unknown>[] | null;
}): ReactElement | null {
  const items = computeStatusCounts(p.target, p.projection, p.rows);
  if (!items.length) return null;
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-3" data-testid="about-view-status-counts">
      <span className="text-small font-medium text-ink">{t("about-view-status-counts")}</span>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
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
