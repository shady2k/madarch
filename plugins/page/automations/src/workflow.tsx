import {
  hashHref,
  type OperationDispatch,
  type UiAlertProps,
  type UiButtonProps,
  type UiPageHeaderProps,
  type UiSkeletonProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { Page } from "./model.ts";
import {
  available,
  EmptyState,
  fText,
  isRuleEnabled,
  labelOf,
  RunRow,
  workflowTitle,
  type Bindings,
  type Row,
} from "./rows.tsx";
import { WorkflowForm, type ViewProps } from "./workflow-form.tsx";

type Mode = "overview" | "run" | "settings";
const modeOf = (route?: readonly string[]): Mode => {
  const part = route?.[2];
  return part === "run" || part === "settings" ? part : "overview";
};

function History({ ctx, b, page, id }: ViewProps) {
  const Card = ctx.component("ui.card");
  const runs = page.data?.runs.filter((run) => fText(run, b.runFields?.ruleId) === id) ?? [];
  const rows = runs.map((row) => ({
    key: fText(row, b.runFields?.id),
    content: (
      <RunRow
        row={row}
        ctx={ctx}
        b={b}
        pending={page.pending}
        cancel={() => {
          void page.invoke(b.operations?.run?.cancel, { id: fText(row, b.runFields?.id) });
        }}
      />
    ),
  }));
  return (
    <Card
      title={t("history")}
      variant="reading"
      rows={rows}
      content={
        !rows.length ? <EmptyState context={ctx} tab="runs" filtered={false} reset={() => undefined} /> : undefined
      }
    />
  );
}

function Overview(props: ViewProps & { rule: Row }): ReturnType<typeof History> {
  const { ctx, b, id, rule } = props;
  const Button = ctx.component<UiButtonProps>("ui.button");
  const prefix = ctx.route?.[0];
  const enabled = isRuleEnabled(b, rule);
  const canRun = available(ctx, b.operations?.run?.start);
  const canSettings = available(ctx, b.operations?.rule?.update);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 text-small text-secondary" data-testid="workflow-status">
          {labelOf(b, enabled ? "enabled" : "paused")}
        </p>
        <div className="ml-auto flex flex-wrap gap-2">
          {canRun &&
            (prefix ? (
              <Button href={hashHref(prefix, id, "run")} size="sm">
                {t("start")}
              </Button>
            ) : null)}
          {canSettings &&
            (prefix ? (
              <Button href={hashHref(prefix, id, "settings")} variant="outline" size="sm">
                {t("settings")}
              </Button>
            ) : null)}
        </div>
      </div>
      <History {...props} />
    </>
  );
}

function WorkflowContent({ props, rule, mode }: { props: ViewProps; rule: Row | undefined; mode: Mode }) {
  const { ctx, b, page } = props;
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const Skeleton = ctx.component<UiSkeletonProps>("ui.skeleton");
  if (page.data === undefined) return <Skeleton label={t("loading")} />;
  if (page.data === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  const operation = fText(rule, b.ruleFields?.operation);
  const schema: OperationDispatch | undefined = ctx.operations.find((op) => op.name === operation)?.dispatch;
  if (!rule || !schema) return <Alert variant="problem">{t("workflow-missing")}</Alert>;
  return (
    <>
      {page.failed && <Alert variant="problem">{t("write-error")}</Alert>}
      {mode === "overview" ? (
        <Overview {...props} rule={rule} />
      ) : (
        <WorkflowForm
          key={`${props.id}:${fText(rule, b.ruleFields?.revision)}:${mode}`}
          {...props}
          rule={rule}
          operation={operation}
          schema={schema}
          settings={mode === "settings"}
          {...(mode === "run" && ctx.route?.[0]
            ? {
                onDone: () => {
                  location.hash = hashHref(ctx.route?.[0] ?? "", props.id);
                },
              }
            : {})}
        />
      )}
    </>
  );
}

export function WorkflowPage(props: ViewProps) {
  const { ctx, b, page, id } = props;
  const Header = ctx.component<UiPageHeaderProps>("ui.page-header");
  const Button = ctx.component<UiButtonProps>("ui.button");
  const prefix = ctx.route?.[0];
  const mode = modeOf(ctx.route);
  const rule = page.data?.rules.find((r) => fText(r, b.ruleFields?.id) === id) as Row | undefined;
  const title = rule ? workflowTitle(rule, b) : t("title");
  const suffix = mode === "settings" ? t("settings") : mode === "run" ? t("parameters") : "";
  return (
    <>
      <Header
        title={suffix ? `${title} · ${suffix}` : title}
        actions={
          prefix && mode !== "overview" ? (
            <Button href={hashHref(prefix, id)} variant="outline" size="sm">
              {t("back-workflow")}
            </Button>
          ) : prefix ? (
            <Button href={hashHref(prefix)} variant="outline" size="sm">
              {t("back")}
            </Button>
          ) : undefined
        }
      />
      <WorkflowContent props={props} rule={rule} mode={mode} />
    </>
  );
}
