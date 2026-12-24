import { localization } from "@madarch/contract-i18n";
import { record, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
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
export function ruleDescription(r: Row, b: Bindings, ctx?: UiComponentContext): string {
  const [rf, tf] = [b.ruleFields, b.triggerFields];
  const trig = rf ? record(r[rf.trigger]) : undefined;
  const sched = [fText(trig, tf?.cron), fText(trig, tf?.timeZone)].filter(Boolean).join(" · ");
  const topic = fText(trig, tf?.topic);
  const triggerText = topic ? t("event-trigger") : sched || t("row-manual");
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
type Base = { readonly row: Row; readonly b: Bindings; readonly ctx: UiComponentContext; readonly pending: boolean };
function RunTime({ b, run }: { readonly b: Bindings; readonly run: Row }) {
  const date = fText(run, b.runFields?.startedAt);
  return Number.isFinite(Date.parse(date)) ? <time dateTime={date}>{new Date(date).toLocaleString()}</time> : null;
}
function RunBadge({ ctx, b, run }: { readonly ctx: UiComponentContext; readonly b: Bindings; readonly run: Row }) {
  const Badge = ctx.component<UiBadgeProps>("ui.badge");
  const raw = runStatusOf(b, run);
  return <Badge variant={b.runStatus?.attention.includes(raw) ? "attention" : "neutral"}>{statusText(b, raw)}</Badge>;
}
export function workflowTitle(row: Row, b: Bindings) {
  const locales = record(row.titles);
  return fText(locales, localization()?.language().split("-")[0]) || fText(row, b.ruleFields?.name);
}
export function runTitle(run: Row, rule: Row | undefined, b: Bindings) {
  return (rule ? workflowTitle(rule, b) : "") || fText(run, b.runFields?.name);
}
export function RunRow({
  row,
  rule,
  b,
  ctx,
  cancel,
  pending,
}: Base & { readonly rule?: Row | undefined; readonly cancel: (r: Row) => void }) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const raw = runStatusOf(b, row);
  return (
    <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center">
      <strong className="flex-1 break-words">{runTitle(row, rule, b)}</strong>
      <div className="text-small text-secondary tabular-nums">
        <RunTime b={b} run={row} />
      </div>
      <div>
        <RunBadge ctx={ctx} b={b} run={row} />
      </div>
      {isCancellable(b, raw) && available(ctx, b.operations?.run?.cancel) && (
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => {
            cancel(row);
          }}
        >
          {t("cancel")}
        </Button>
      )}
    </div>
  );
}
