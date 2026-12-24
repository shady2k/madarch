import { WorkflowPage } from "./workflow.tsx";
import {
  hashHref,
  record,
  type JsonValue,
  type UiAlertProps,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiSkeletonProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { RuleEditor } from "./editor.tsx";
import { usePage, type Page } from "./model.ts";
import { filterLabelOf, latestRuns, visible } from "./list-model.ts";
import { t } from "./messages.ts";
import {
  available,
  EmptyState,
  fText,
  isRuleEnabled,
  ruleDescription,
  runStatusOf,
  statusText,
  workflowTitle,
  type Bindings,
  type Row,
} from "./rows.tsx";
import { automationTableProps, buildRunsView, formatDate } from "./table-view.ts";

type ViewProps = { readonly ctx: UiComponentContext; readonly b: Bindings; readonly page: Page };
function startedRunId(b: Bindings, response: unknown): string {
  const run = record(record(response)?.value);
  return run ? fText(run, b.runFields?.id ?? "runId") : "";
}
function openRun(ctx: UiComponentContext, b: Bindings, ruleId: string, response: unknown) {
  const runId = startedRunId(b, response);
  if (runId && ruleId) location.hash = hashHref(ctx.route?.[0] ?? "automations", ruleId, "runs", runId);
}
const startRun = (ctx: UiComponentContext, b: Bindings, page: Page) => (r: Row) => {
  const rf = b.ruleFields;
  const ruleId = rf ? fText(r, rf.id) : "";
  void page
    .invokeResult(b.operations?.run?.start, {
      id: ruleId,
      revision: rf ? r[rf.revision] : undefined,
    })
    .then((result) => {
      if (result.ok) openRun(ctx, b, ruleId, result.response);
    });
};
const toggleRule = (b: Bindings, page: Page) => (r: Row, next: boolean) => {
  const rf = b.ruleFields;
  void page.invoke(
    b.operations?.rule?.update,
    {
      id: rf ? r[rf.id] : undefined,
      revision: rf ? r[rf.revision] : undefined,
      enabled: next,
    },
    true,
  );
};
const cancelRun = (b: Bindings, page: Page) => (r: Row) => {
  const rf = b.runFields;
  void page.invoke(b.operations?.run?.cancel, { id: rf ? r[rf.id] : undefined });
};
function ruleStartActions(canStart: boolean, on: boolean, pending: boolean, onStart: () => void) {
  if (!canStart) return {};
  return {
    actions: [
      {
        id: "start",
        label: t("start"),
        disabled: pending || !on,
        ...(on ? {} : { title: t("enable-first") }),
        variant: "outline" as const,
        onClick: onStart,
      },
    ],
  };
}
function ruleToggleProps(
  canUpdate: boolean,
  source: Row,
  b: Bindings,
  page: Page,
  on: boolean,
  toggle: (r: Row, next: boolean) => void,
) {
  if (!canUpdate) return {};
  return {
    toggle: {
      checked: on,
      label: workflowTitle(source, b),
      disabled: page.pending,
      onChange: (next: boolean) => {
        toggle(source, next);
      },
    },
    onOpen: () => {
      page.edit(source);
    },
  };
}
function ruleRowControls(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  byId: Map<string, Row>,
): (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined {
  const [toggle, start] = [toggleRule(b, page), startRun(ctx, b, page)];
  const canUpdate = available(ctx, b.operations?.rule?.update);
  const canStart = available(ctx, b.operations?.run?.start);
  return (row) => {
    const source = byId.get(typeof row.id === "string" ? row.id : "");
    if (!source) return undefined;
    const on = isRuleEnabled(b, source);
    return {
      ...ruleToggleProps(canUpdate, source, b, page, on, toggle),
      subtitle: ruleDescription(source, b, ctx),
      ...ruleStartActions(canStart, on, page.pending, () => {
        start(source);
      }),
    };
  };
}
function buildRulesView(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  shown: readonly Row[],
  latest: Map<string, Row>,
): UiCollectionViewProps {
  const byId = new Map(shown.map((r) => [fText(r, b.ruleFields?.id), r]));
  const rows = shown.map((row) => {
    const id = fText(row, b.ruleFields?.id);
    const run = latest.get(id);
    const status = run ? statusText(b, runStatusOf(b, run)) : "";
    const lastRun = run ? formatDate(fText(run, b.runFields?.startedAt)) : "";
    return { id, name: workflowTitle(row, b), status, lastRun };
  });
  return automationTableProps(
    b,
    page,
    "automation-rules",
    "automation-rule",
    ["name", "status", "lastRun"],
    rows,
    ruleRowControls(ctx, b, page, byId),
  );
}
