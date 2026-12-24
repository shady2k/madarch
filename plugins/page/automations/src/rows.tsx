import { localization } from "@madarch/contract-i18n";
import { record, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { operationTitle } from "./description.ts";
import { t, tKey } from "./messages.ts";

export type Row = Record<string, unknown>;
export type Bindings = NonNullable<NonNullable<UiComponentContext["props"]>["automations"]>;
const text = (v: unknown) => (typeof v === "string" ? v : "");
export const fText = (row: Row | undefined, k: string | undefined) => (row && k ? text(row[k]) : "");
export const available = (ctx: UiComponentContext, op?: string): op is string =>
  Boolean(op && ctx.operations.some(({ name }) => name === op));
export const labelOf = (b: Bindings, key: string) => tKey(b.labels?.[key], key);
export const statusText = (b: Bindings, raw: string) => {
  const keys = b.runStatus?.labelKeys;
  return tKey(keys && Object.hasOwn(keys, raw) ? keys[raw] : keys?.unknown, raw);
};
export const isCancellable = (b: Bindings, st: string) => Boolean(b.runStatus?.cancellable.includes(st));
export const isRuleEnabled = (b: Bindings, r: Row) => Boolean(b.ruleFields && r[b.ruleFields.enabled] === true);
export const runStatusOf = (b: Bindings, r: Row) => fText(r, b.runFields?.status);
export function ruleDescription(r: Row, b: Bindings, ctx?: UiComponentContext): string {
  const [rf, tf] = [b.ruleFields, b.triggerFields];
  const trig = rf ? record(r[rf.trigger]) : undefined;
  const sched = [fText(trig, tf?.cron), fText(trig, tf?.timeZone)].filter(Boolean).join(" · ");
  const triggerText = fText(trig, tf?.topic) || sched || t("row-manual");
  return [triggerText, operationTitle(ctx, fText(r, rf?.operation))].filter(Boolean).join(" → ");
}
type EmptyProps = {
  readonly context: UiComponentContext;
  readonly tab: "rules" | "runs";
  readonly filtered: boolean;
  readonly reset: () => void;
};
export function EmptyState(p: EmptyProps) {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const title = p.filtered ? t("empty") : p.tab === "rules" ? t("rules-empty-title") : t("runs-empty-title");
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 py-8">
      <p className="m-0 text-body font-medium text-ink">{title}</p>
      {p.filtered ? (
        <Button variant="outline" size="sm" onClick={p.reset}>
          {t("reset-filters")}
        </Button>
      ) : (
        <p className="m-0 text-small text-secondary">{p.tab === "rules" ? t("rules-empty") : t("runs-empty")}</p>
      )}
    </div>
  );
}
export function workflowTitle(row: Row, b: Bindings) {
  const locales = record(row.titles);
  return fText(locales, localization()?.language().split("-")[0]) || fText(row, b.ruleFields?.name);
}
