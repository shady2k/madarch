import {
  hashHref,
  type JsonValue,
  type UiCollectionRowControls,
  type UiCollectionViewProps,
  type UiComponentContext,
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
  type Bindings,
  type Row,
} from "./rows.tsx";
import type { Page } from "./model.ts";

export const formatDate = (raw: string) => (Number.isFinite(Date.parse(raw)) ? new Date(raw).toLocaleString() : "");

export const attentionVariants = (b: Bindings) =>
  Object.fromEntries((b.runStatus?.attention ?? []).map((st) => [statusText(b, st).toLowerCase(), "attention"]));

export function runHref(ctx: UiComponentContext, b: Bindings, row: Row): string | undefined {
  const [prefix, ruleId, runId] = [
    ctx.route?.[0] ?? "automations",
    fText(row, b.runFields?.ruleId),
    fText(row, b.runFields?.id),
  ];
  return ruleId && runId ? hashHref(prefix, ruleId, "runs", runId) : undefined;
}

export function automationTableProps(
  b: Bindings,
  page: Page,
  sourceId: string,
  entityKind: string,
  columns: readonly string[],
  rows: readonly Record<string, string>[],
  rowControls: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined,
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
      view: { display: "table", density: "normal", columns },
    },
    views: [],
    fields: [
      { key: "name", label: labelOf(b, "name"), format: "text", sortable: false },
      { key: "status", label: t("result"), format: "text", sortable: false },
      { key: columns[2] ?? "startedAt", label: t("started"), format: "text", sortable: false },
    ],
    state: { search: page.query, offset: 0, limit: rows.length || 1, busy: page.pending },
    allowed: [],
    onIntent: () => {},
    rowControls,
    badgeColumns: ["status"],
    statusVariants: attentionVariants(b),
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

export function buildRunsView(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  shown: readonly Row[],
  cancel: (row: Row) => void,
): UiCollectionViewProps {
  const byId = new Map(shown.map((row) => [fText(row, b.runFields?.id), row]));
  const rules = new Map((page.data?.rules ?? []).map((rule) => [fText(rule, b.ruleFields?.id), rule]));
  const rows = shown.map((row) => ({
    id: fText(row, b.runFields?.id),
    name: runTitle(row, rules.get(fText(row, b.runFields?.ruleId)), b),
    status: statusText(b, runStatusOf(b, row)),
    startedAt: formatDate(fText(row, b.runFields?.startedAt)),
  }));
  return automationTableProps(
    b,
    page,
    "automation-runs",
    "automation-run",
    ["name", "status", "startedAt"],
    rows,
    runRowControls(ctx, b, page, byId, cancel),
  );
}
