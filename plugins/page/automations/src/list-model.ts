import type { UiComponentContext } from "@madarch/contract-ui";
import {
  fText,
  isCancellable,
  isRuleEnabled,
  labelOf,
  ruleSearch,
  runStatusOf,
  runTitle,
  statusText,
  workflowTitle,
  type Bindings,
  type EventOption,
  type Row,
} from "./rows.tsx";
import { t } from "./messages.ts";
import type { Page } from "./model.ts";

function ruleOfRun(row: Row, page: Page, b: Bindings): Row | undefined {
  const id = fText(row, b.runFields?.ruleId);
  if (!id) return undefined;
  return page.data?.rules.find((rule) => fText(rule, b.ruleFields?.id) === id);
}
function ruleSearchWithStatus(
  row: Row,
  run: Row | undefined,
  b: Bindings,
  ctx: UiComponentContext,
  events: readonly EventOption[],
) {
  return [
    workflowTitle(row, b),
    fText(row, b.ruleFields?.name),
    ruleSearch(row, b, ctx, events),
    t(isRuleEnabled(b, row) ? "enabled" : "paused"),
    run ? statusText(b, runStatusOf(b, run)) : t("never-run"),
  ].join(" ");
}

export function visible(
  row: Row,
  page: Page,
  b: Bindings,
  ctx: UiComponentContext,
  latest: ReadonlyMap<string, Row>,
): boolean {
  const isRule = page.tab === "rules";
  const active = isRule ? isRuleEnabled(b, row) : isCancellable(b, runStatusOf(b, row));
  if (page.filter && !active) return false;
  const hay = isRule
    ? ruleSearchWithStatus(row, latest.get(fText(row, b.ruleFields?.id)), b, ctx, page.eventOptions)
    : [runTitle(row, ruleOfRun(row, page, b), b), fText(row, b.runFields?.name)].join(" ");
  return hay.toLowerCase().includes(page.query.trim().toLowerCase());
}
export function latestRuns(runs: readonly Row[], b: Bindings) {
  const map = new Map<string, Row>();
  for (const run of runs) {
    const id = fText(run, b.runFields?.ruleId);
    if (id && !map.has(id)) map.set(id, run);
  }
  return map;
}
export const filterLabelOf = (b: Bindings, isRule: boolean) =>
  isRule ? labelOf(b, "enabled") : statusText(b, b.runStatus?.cancellable.at(-1) ?? "");
