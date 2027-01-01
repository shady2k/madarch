import { localization } from "@madarch/contract-i18n";
import {
  jsonObject,
  type JsonObject,
  type JsonValue,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { operationTitle } from "./description.ts";
import { formatTime, parseSimple } from "./schedule-cron.ts";
import { t, tKey } from "./messages.ts";

type Json = JsonValue | undefined;

export type EventOption = { readonly value: string; readonly label: string };
export type Row = JsonObject;
export type Bindings = NonNullable<NonNullable<UiComponentContext["props"]>["automations"]>;
const text = (v: Json) => (typeof v === "string" ? v : "");
export const fText = (row: Row | undefined, k: string | undefined) => (row && k ? text(row[k]) : "");
export const available = (ctx: UiComponentContext, op?: string): op is string =>
  Boolean(op && ctx.operations.some(({ name }) => name === op));
export const labelOf = (b: Bindings, key: string) => tKey(b.labels?.[key], key);
export const statusText = (b: Bindings, raw: string) => {
  const keys = b.runStatus?.labelKeys;
  const key = keys && Object.hasOwn(keys, raw) ? keys[raw] : keys?.unknown;
  return tKey(key, raw);
};
export const isCancellable = (b: Bindings, st: string) => Boolean(b.runStatus?.cancellable.includes(st));
const isCancelRejected = (err: unknown): boolean => {
  const status = typeof err === "object" && err !== null && "status" in err ? err.status : undefined;
  const message = err instanceof Error ? err.message : "";
  return status === 422 || message === "Automation run cannot be cancelled";
};
export const cancelRunError =
  (b: Bindings, runId: string) =>
  (err: unknown, refreshed?: { readonly runs: readonly Row[] } | null): string | undefined => {
    if (!isCancelRejected(err)) return undefined;
    const run = refreshed?.runs.find((r) => fText(r, b.runFields?.id) === runId);
    if (!run) return t("cancel-failed");
    return isCancellable(b, runStatusOf(b, run)) ? t("cancel-still-active") : t("cancel-already-finished");
  };
export const isRuleEnabled = (b: Bindings, r: Row) => Boolean(b.ruleFields && r[b.ruleFields.enabled] === true);
export const runStatusOf = (b: Bindings, r: Row) => fText(r, b.runFields?.status);
function scheduleLabel(cron: string, zone: string) {
  const simple = parseSimple(cron);
  const label =
    simple?.days.length === 7 ? t("trigger-daily", { time: formatTime(simple.hour, simple.minute) }) : t("schedule");
  return [label, zone].filter(Boolean).join(" · ");
}
export function ruleTrigger(row: Row, b: Bindings, events: readonly EventOption[]): string {
  const trigger = b.ruleFields ? jsonObject(row[b.ruleFields.trigger]) : undefined;
  const cron = fText(trigger, b.triggerFields?.cron);
  const zone = fText(trigger, b.triggerFields?.timeZone);
  if (cron) return scheduleLabel(cron, zone);
  const topic = fText(trigger, b.triggerFields?.topic);
  if (!topic) return t("row-manual");
  const { label } = events.find((event) => event.value === topic) ?? { label: t("trigger-event") };
  return label;
}
export const ruleAction = (row: Row, b: Bindings, ctx: UiComponentContext) =>
  operationTitle(ctx, fText(row, b.ruleFields?.operation));
export function ruleSearch(row: Row, b: Bindings, ctx: UiComponentContext, events: readonly EventOption[]): string {
  const trigger = b.ruleFields ? jsonObject(row[b.ruleFields.trigger]) : undefined;
  return [ruleTrigger(row, b, events), ruleAction(row, b, ctx), fText(trigger, b.triggerFields?.topic)].join(" ");
}
type EmptyProps = {
  readonly context: UiComponentContext;
  readonly tab: "rules" | "runs";
  readonly filtered: boolean;
  readonly reset: () => void;
};
export function EmptyState(p: EmptyProps) {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Message = p.context.component<UiCollectionMessageProps>("ui.collection-message");
  const title = p.filtered ? t("empty") : p.tab === "rules" ? t("rules-empty-title") : t("runs-empty-title");
  return (
    <Message
      kind={p.filtered ? "filter" : "empty"}
      title={title}
      className="py-8"
      {...(p.filtered
        ? {
            action: (
              <Button variant="outline" size="sm" onClick={p.reset}>
                {t("reset-filters")}
              </Button>
            ),
          }
        : { description: p.tab === "rules" ? t("rules-empty") : t("runs-empty") })}
    />
  );
}
export function workflowTitle(row: Row, b: Bindings) {
  const locales = jsonObject(row.titles);
  const language = localization()?.language().split("-")[0];
  const preset = b.defaultWorkflow;
  const presetTitle = preset && fText(row, b.ruleFields?.id) === preset.id ? fText(preset.titles, language) : "";
  return fText(locales, language) || presetTitle || fText(row, b.ruleFields?.name);
}

export const statusVariant = (b: Bindings, raw: string) => b.runStatus?.variants?.[raw] ?? "neutral";
export function runTitle(run: Row, rule: Row | undefined, b: Bindings) {
  return (rule ? workflowTitle(rule, b) : "") || fText(run, b.runFields?.name);
}
