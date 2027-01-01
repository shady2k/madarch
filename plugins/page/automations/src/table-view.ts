import { useState } from "react";
import { localization } from "@madarch/contract-i18n";
import {
  hashHref,
  type JsonValue,
  type UiCollectionRowControls,
  type UiCollectionViewProps,
  type UiComponentContext,
  type ViewSpec,
  jsonObject,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  available,
  fText,
  isCancellable,
  labelOf,
  runStatusOf,
  runTitle,
  statusText,
  statusVariant,
  type Bindings,
  type Row,
} from "./rows.tsx";
import type { Page } from "./model.ts";

type Json = JsonValue | undefined;

export const formatDate = (raw: string) => {
  if (!Number.isFinite(Date.parse(raw))) return "";
  const lang = localization()?.language() ?? "en";
  return new Date(raw).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
};

export function durationText(started: string, finished: string): string {
  const delta = Date.parse(finished) - Date.parse(started);
  if (!Number.isFinite(delta) || delta < 0) return "—";
  const seconds = Math.floor(delta / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export const attentionVariants = (b: Bindings) =>
  Object.fromEntries((b.runStatus?.attention ?? []).map((st) => [statusText(b, st).toLowerCase(), "attention"]));
const countOf = (value: Json, fallback = 0) => (typeof value === "number" ? value : fallback);
const summaryOf = (b: Bindings, row: Row) => jsonObject(row[b.runFields?.summary ?? ""]);
function runSummary(b: Bindings, row: Row): string {
  const summary = summaryOf(b, row);
  const records = countOf(summary?.records);
  const errors = countOf(summary?.errors, Number(Boolean(fText(row, b.runFields?.error))));
  return (
    [
      records > 0 ? t("summary-records", { count: records }) : "",
      errors > 0 ? t("summary-errors", { count: errors }) : "",
    ]
      .filter(Boolean)
      .join(" · ") || "—"
  );
}
const fieldLabels = {
  timing: "status",
  lastRun: "last-run",
  status: "status",
  startedAt: "started",
  duration: "duration",
  finishedAt: "finished",
  summary: "result",
} as const;

export function runHref(ctx: UiComponentContext, b: Bindings, row: Row): string | undefined {
  const [prefix, ruleId, runId] = [
    ctx.route?.[0] ?? "automations",
    fText(row, b.runFields?.ruleId),
    fText(row, b.runFields?.id),
  ];
  return ruleId && runId ? hashHref(prefix, ruleId, "runs", runId) : undefined;
}

function tableFields(b: Bindings, columns: readonly string[]): UiCollectionViewProps["fields"] {
  return columns.map((key) => ({
    key,
    label: key === "name" ? labelOf(b, "name") : t(fieldLabels[key as keyof typeof fieldLabels]),
    format: "text",
    sortable: false,
  }));
}
const variantsOf = (rows: readonly Record<string, string>[], column: string) =>
  Object.fromEntries(rows.map((row) => [row[column]?.toLowerCase() ?? "", row.variant ?? "neutral"]));

export function automationTableProps(
  b: Bindings,
  page: Page,
  sourceId: string,
  entityKind: string,
  columns: readonly string[],
  rows: readonly Record<string, string>[],
  rowControls: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined,
  badgeColumn = "status",
  selectedColumns = columns,
): UiCollectionViewProps {
  return {
    data: {
      format: "row-set",
      version: "1.0.0",
      source: { entityKind: sourceId, id: sourceId },
      entityKind,
      idField: "id",
      titleField: "name",
      total: rows.length,
      offset: 0,
      limit: rows.length || 1,
      rows,
      view: { display: "table", density: "normal", columns: selectedColumns },
    },
    views: [],
    fields: tableFields(b, columns),
    state: { search: page.query, offset: 0, limit: rows.length || 1, busy: page.pending },
    allowed: [],
    onIntent: () => {},
    rowControls,
    badgeColumns: [badgeColumn],
    statusIcons: true,
    showStatusLabels: true,
    statusVariants: variantsOf(rows, badgeColumn),
    compact: true,
    hideChrome: true,
  };
}

export function runRowControls(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  byId: ReadonlyMap<string, Row>,
  cancel: (row: Row) => void,
): (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined {
  const canCancel = available(ctx, b.operations?.run?.cancel);
  return (row) => {
    const source = byId.get(typeof row.id === "string" ? row.id : "");
    if (!source) return undefined;
    const href = runHref(ctx, b, source);
    const cancellable = canCancel && isCancellable(b, runStatusOf(b, source));
    if (!href && !cancellable) return undefined;
    return {
      ...(href ? { href } : {}),
      ...(cancellable
        ? {
            actions: [
              {
                id: "cancel",
                label: t("cancel"),
                disabled: page.pending,
                variant: "outline" as const,
                onClick: () => {
                  cancel(source);
                },
              },
            ],
          }
        : {}),
    };
  };
}

function runTableRow(b: Bindings, row: Row, rulesById: ReadonlyMap<string, Row>) {
  const started = fText(row, b.runFields?.startedAt);
  const finished = fText(row, b.runFields?.finishedAt);
  const status = runStatusOf(b, row);
  return {
    id: fText(row, b.runFields?.id),
    name: runTitle(row, rulesById.get(fText(row, b.runFields?.ruleId)), b),
    status: statusText(b, status),
    variant: statusVariant(b, status),
    startedAt: formatDate(started) || "—",
    finishedAt: formatDate(finished) || "—",
    duration: durationText(started, finished),
    summary: runSummary(b, row),
  };
}

function runRows(
  b: Bindings,
  page: Page,
  shown: readonly Row[],
): {
  readonly rows: readonly Record<string, string>[];
  readonly byId: ReadonlyMap<string, Row>;
} {
  const rulesById = new Map((page.data?.rules ?? []).map((rule) => [fText(rule, b.ruleFields?.id), rule]));
  return {
    rows: shown.map((row) => runTableRow(b, row, rulesById)),
    byId: new Map(shown.map((row) => [fText(row, b.runFields?.id), row])),
  };
}

export function buildRunsView(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  shown: readonly Row[],
  cancel: (row: Row) => void,
): UiCollectionViewProps {
  const { rows, byId } = runRows(b, page, shown);
  const defaults = ["name", "status", "startedAt", "duration", "summary"] as const;
  return automationTableProps(
    b,
    page,
    "automation-runs",
    "automation-run",
    [...defaults, "finishedAt"],
    rows,
    runRowControls(ctx, b, page, byId, cancel),
    "status",
    defaults,
  );
}

export function useRunsView(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  shown: readonly Row[],
  cancel: (row: Row) => void,
): UiCollectionViewProps {
  const { rows, byId } = runRows(b, page, shown);
  const defaults = ["name", "status", "startedAt", "duration", "summary"];
  const [settings, setSettings] = useState<ViewSpec>({});
  const table = automationTableProps(
    b,
    page,
    "automation-runs",
    "automation-run",
    [...defaults, "finishedAt"],
    rows,
    runRowControls(ctx, b, page, byId, cancel),
    "status",
    settings.columns ?? defaults,
  );
  return {
    ...table,
    mobileColumns: defaults,
    columnsOnly: true,
    allowed: ["preview"],
    onIntent: (intent) => {
      if (intent.kind === "preview") setSettings(intent.settings);
    },
  };
}
