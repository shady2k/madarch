import { record, type UiBadgeProps, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type Row = Record<string, unknown>;
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const available = (context: UiComponentContext, action: string): boolean =>
  context.operations.some(({ name }) => name === action);
const statuses = {
  queued: () => t("queued"),
  running: () => t("running"),
  partial: () => t("partial"),
  completed: () => t("completed"),
  failed: () => t("failed"),
  cancelled: () => t("cancelled"),
  skipped: () => t("skipped"),
  denied: () => t("denied"),
  revoked: () => t("revoked"),
  unknown: () => t("unknown"),
} as const;

export function ruleDescription(row: Row): string {
  const trigger = record(row.trigger);
  const schedule = [text(trigger?.cron), text(trigger?.timeZone)].filter(Boolean).join(" · ");
  return [text(trigger?.topic) || schedule, text(row.operation)].filter(Boolean).join(" → ");
}

export function EmptyState({
  context,
  tab,
  filtered,
  reset,
}: {
  readonly context: UiComponentContext;
  readonly tab: "rules" | "runs";
  readonly filtered: boolean;
  readonly reset: () => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  const title = filtered ? t("empty") : tab === "rules" ? t("rules-empty-title") : t("runs-empty-title");
  const body = tab === "rules" ? t("rules-empty") : t("runs-empty");
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 py-8">
      <p className="m-0 text-body font-medium text-ink">{title}</p>
      {filtered ? (
        <Button variant="outline" size="sm" onClick={reset}>
          {t("reset-filters")}
        </Button>
      ) : (
        <p className="m-0 text-small text-secondary">{body}</p>
      )}
    </div>
  );
}

interface RuleProps {
  readonly row: Row;
  readonly context: UiComponentContext;
  readonly edit: (row: Row) => void;
  readonly start: (row: Row) => void;
  readonly pending: boolean;
  readonly latest?: Row | undefined;
}

function RuleName({ context, row, edit }: Pick<RuleProps, "context" | "row" | "edit">) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      {available(context, "automation.rule.update") ? (
        <Button
          variant="ghost"
          size="content"
          className="font-semibold"
          onClick={() => {
            edit(row);
          }}
        >
          {text(row.name)}
        </Button>
      ) : (
        <strong>{text(row.name)}</strong>
      )}
    </>
  );
}

export function RuleRow({ row, context, edit, start, latest, pending }: RuleProps) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li className="flex flex-col gap-2 border-b border-[var(--border)] py-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <RuleName context={context} row={row} edit={edit} />
        <div className="break-words text-small text-secondary">{ruleDescription(row)}</div>
      </div>
      <div className="text-small text-secondary tabular-nums">
        {row.enabled === true ? t("enabled") : t("paused")}
        {latest ? (
          <>
            {" "}
            · <RunTime run={latest} />
          </>
        ) : null}
      </div>
      <div>{latest ? <RunBadge context={context} run={latest} /> : null}</div>
      {row.enabled === true && available(context, "automation.run.start") ? (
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
      ) : null}
    </li>
  );
}

function RunTime({ run }: { readonly run: Row }) {
  const date = text(run.startedAt);
  const time = Date.parse(date);
  return Number.isFinite(time) ? <time dateTime={date}>{new Date(time).toLocaleString()}</time> : null;
}

function RunBadge({ context, run }: { readonly context: UiComponentContext; readonly run: Row }) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const raw = text(run.status);
  const status = Object.hasOwn(statuses, raw) ? statuses[raw as keyof typeof statuses] : statuses.unknown;
  return (
    <Badge variant={raw === "failed" || raw === "denied" || raw === "revoked" ? "attention" : "neutral"}>
      {status()}
    </Badge>
  );
}

export function RunRow({
  context,
  run,
  cancel,
  pending,
}: {
  readonly context: UiComponentContext;
  readonly run: Row;
  readonly pending: boolean;
  readonly cancel: (run: Row) => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li className="flex flex-col gap-2 border-b border-[var(--border)] py-4 sm:flex-row sm:items-center">
      <strong className="flex-1 break-words">{text(run.name)}</strong>
      <div className="text-small text-secondary tabular-nums">
        <RunTime run={run} />
      </div>
      <div>
        <RunBadge context={context} run={run} />
      </div>
      {(run.status === "queued" || run.status === "running") && available(context, "automation.run.cancel") ? (
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => {
            cancel(run);
          }}
        >
          {t("cancel")}
        </Button>
      ) : null}
    </li>
  );
}
