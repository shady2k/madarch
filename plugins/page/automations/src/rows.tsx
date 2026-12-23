import { localization } from "@madarch/contract-i18n";
import { hashHref, record, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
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
  const triggerText = fText(trig, tf?.topic) || sched;
  if (!triggerText) return t("row-manual");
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
const canStart = (ctx: UiComponentContext, b: Bindings, on: boolean) => on && available(ctx, b.operations?.run?.start);
const isTypedWorkflow = (ctx: UiComponentContext, b: Bindings, row: Row) =>
  ctx.operations.some((op) => op.name === fText(row, b.ruleFields?.operation) && op.dispatch);
function RuleTitle({ row, b, ctx, edit }: Pick<Base, "row" | "b" | "ctx"> & { readonly edit: (r: Row) => void }) {
  const [Button, name] = [ctx.component<UiButtonProps>("ui.button"), workflowTitle(row, b)];
  const typed = isTypedWorkflow(ctx, b, row);
  const prefix = ctx.route?.[0];
  if (typed && prefix)
    return (
      <Button variant="link" size="content" href={hashHref(prefix, fText(row, b.ruleFields?.id))}>
        {name}
      </Button>
    );
  if (!available(ctx, b.operations?.rule?.update)) return <strong>{name}</strong>;
  return (
    <Button
      variant="ghost"
      size="content"
      className="font-semibold"
      onClick={() => {
        edit(row);
      }}
    >
      {name}
    </Button>
  );
}
const RuleStatus = (p: { b: Bindings; on: boolean; latest?: Row | undefined }) => (
  <div className="text-small text-secondary tabular-nums">
    {labelOf(p.b, p.on ? "enabled" : "paused")}
    {p.latest && (
      <>
        {" "}
        · <RunTime b={p.b} run={p.latest} />
      </>
    )}
  </div>
);
function StartAction({ row, b, ctx, start, pending }: Base & { readonly start: (r: Row) => void }) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const typed = isTypedWorkflow(ctx, b, row);
  const prefix = ctx.route?.[0];
  if (typed && prefix) {
    return (
      <Button variant="outline" size="sm" href={hashHref(prefix, fText(row, b.ruleFields?.id), "run")}>
        {t("start")}
      </Button>
    );
  }
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() => {
        start(row);
      }}
    >
      {t("start")}
    </Button>
  );
}
export function RuleRow({
  row,
  b,
  ctx,
  edit,
  start,
  latest,
  pending,
}: Base & { readonly edit: (r: Row) => void; readonly start: (r: Row) => void; readonly latest?: Row | undefined }) {
  const on = isRuleEnabled(b, row);
  return (
    <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <RuleTitle row={row} b={b} ctx={ctx} edit={edit} />
        <div className="break-words text-small text-secondary">{ruleDescription(row, b, ctx)}</div>
      </div>
      <RuleStatus b={b} on={on} latest={latest} />
      <div>{latest && <RunBadge ctx={ctx} b={b} run={latest} />}</div>
      {canStart(ctx, b, on) && <StartAction row={row} b={b} ctx={ctx} start={start} pending={pending} />}
    </div>
  );
}
export function RunRow({ row, b, ctx, cancel, pending }: Base & { readonly cancel: (r: Row) => void }) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const raw = runStatusOf(b, row);
  return (
    <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center">
      <strong className="flex-1 break-words">{fText(row, b.runFields?.name)}</strong>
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
