import type { UiComponentContext } from "@madarch/contract-ui";
import {
  fText,
  isCancellable,
  isRuleEnabled,
  labelOf,
  ruleDescription,
  runStatusOf,
  statusText,
  type Bindings,
  type Row,
} from "./rows.tsx";
import type { Page } from "./model.ts";

export function visible(row: Row, page: Page, b: Bindings, ctx: UiComponentContext): boolean {
  const isRule = page.tab === "rules";
  const active = isRule ? isRuleEnabled(b, row) : isCancellable(b, runStatusOf(b, row));
  const hay = [fText(row, isRule ? b.ruleFields?.name : b.runFields?.name), isRule ? ruleDescription(row, b, ctx) : ""]
    .join(" ")
    .toLowerCase();
  return (!page.filter || active) && hay.includes(page.query.trim().toLowerCase());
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
