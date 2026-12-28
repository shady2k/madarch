import { useEffect } from "react";
import {
  hashHref,
  type OperationDispatch,
  type UiAlertProps,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiPageHeaderProps,
  type UiSkeletonProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  available,
  cancelRunError,
  EmptyState,
  fText,
  isRuleEnabled,
  labelOf,
  workflowTitle,
  type Row,
} from "./rows.tsx";
import { RunDetails } from "./run-details.tsx";
import { useRunsView } from "./table-view.ts";
import { WorkflowForm, type ViewProps } from "./workflow-form.tsx";

type Mode = "overview" | "run" | "settings" | "details";
const modeOf = (route?: readonly string[]): Mode => {
  const part = route?.[2];
  if (part === "runs" && route?.[3]) return "details";
  return part === "run" || part === "settings" ? part : "overview";
};
const fromOnboarding = () => new URLSearchParams(location.hash.split("?")[1] ?? "").get("onboarding") === "1";

function History({ ctx, b, page, id }: ViewProps) {
  const Card = ctx.component("ui.card");
  const CollectionView = ctx.component<UiCollectionViewProps>("ui.collection-view");
  const runs = page.data?.runs.filter((run) => fText(run, b.runFields?.ruleId) === id) ?? [];
  const cancel = (row: Row) => {
    const runId = fText(row, b.runFields?.id);
    void page.invoke(b.operations?.run?.cancel, { id: runId }, true, cancelRunError(b, runId));
  };
  const view = useRunsView(ctx, b, page, runs, cancel);
  return (
    <Card
      title={t("history")}
      variant="reading"
      content={
        !runs.length ? (
          <EmptyState context={ctx} tab="runs" filtered={false} reset={() => undefined} />
        ) : (
          <CollectionView {...view} />
        )
      }
    />
  );
}
function RunAction(props: { ctx: ViewProps["ctx"]; prefix?: string | undefined; id: string; show: boolean }) {
  const Button = props.ctx.component<UiButtonProps>("ui.button");
  if (!props.show || !props.prefix) return null;
  return (
    <Button href={hashHref(props.prefix, props.id, "run")} size="sm">
      {t("start")}
    </Button>
  );
}
function SettingsAction(props: { ctx: ViewProps["ctx"]; prefix?: string | undefined; id: string; show: boolean }) {
  const Button = props.ctx.component<UiButtonProps>("ui.button");
  if (!props.show || !props.prefix) return null;
  return (
    <Button href={hashHref(props.prefix, props.id, "settings")} variant="outline" size="sm">
      {t("settings")}
    </Button>
  );
}
function Overview(props: ViewProps & { rule: Row }) {
  const { ctx, b, id, rule } = props;
  const enabled = isRuleEnabled(b, rule);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 text-small text-secondary" data-testid="workflow-status">
          {labelOf(b, enabled ? "enabled" : "paused")}
        </p>
        <div className="ml-auto flex flex-wrap gap-2">
          <RunAction ctx={ctx} prefix={ctx.route?.[0]} id={id} show={available(ctx, b.operations?.run?.start)} />
          <SettingsAction ctx={ctx} prefix={ctx.route?.[0]} id={id} show={available(ctx, b.operations?.rule?.update)} />
        </div>
      </div>
      <History {...props} />
    </>
  );
}
const doneFor = (props: ViewProps, mode: Mode) => {
  if (mode !== "run") return undefined;
  const prefix = props.ctx.route?.[0];
  if (!prefix) return undefined;
  return (run?: Row) => {
    const runId = fText(run, props.b.runFields?.id ?? "runId");
    if (runId) {
      location.hash = hashHref(prefix, props.id, "runs", runId);
      return;
    }
    location.hash = fromOnboarding() ? hashHref() : hashHref(prefix, props.id);
  };
};
function FailureAlert({
  ctx,
  failed,
  reason,
}: {
  readonly ctx: ViewProps["ctx"];
  readonly failed: boolean;
  readonly reason?: string | undefined;
}) {
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  return failed ? <Alert variant="problem">{reason ?? t("write-error")}</Alert> : null;
}
type LoadedProps = {
  readonly props: ViewProps;
  readonly rule: Row;
  readonly schema: OperationDispatch;
  readonly operation: string;
  readonly mode: Mode;
};
function LoadedWorkflow({ props, rule, schema, operation, mode }: LoadedProps) {
  const { ctx, page, id } = props;
  if (mode === "overview") {
    return (
      <>
        <FailureAlert ctx={ctx} failed={page.failed} reason={page.errorReason} />
        <Overview {...props} rule={rule} />
      </>
    );
  }
  return (
    <>
      <FailureAlert ctx={ctx} failed={page.failed} reason={page.errorReason} />
      <WorkflowForm
        key={`${id}:${fText(rule, props.b.ruleFields?.revision)}:${mode}`}
        {...props}
        rule={rule}
        operation={operation}
        schema={schema}
        settings={mode === "settings"}
        onDone={doneFor(props, mode)}
      />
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
  return <LoadedWorkflow props={props} rule={rule} schema={schema} operation={operation} mode={mode} />;
}
const headerTitle = (title: string, mode: Mode, runId: string | undefined) => {
  if (mode === "settings") return `${title} · ${t("settings")}`;
  if (mode === "run") return `${title} · ${t("parameters")}`;
  if (mode === "details") return [title, t("run-details"), runId].filter(Boolean).join(" · ");
  return title;
};
function BackAction(props: { ctx: ViewProps["ctx"]; prefix?: string | undefined; id: string; mode: Mode }) {
  const Button = props.ctx.component<UiButtonProps>("ui.button");
  if (!props.prefix) return null;
  const href = props.mode === "overview" ? hashHref(props.prefix) : hashHref(props.prefix, props.id);
  const label = props.mode === "overview" ? t("back") : t("back-workflow");
  return (
    <Button href={href} variant="outline" size="sm">
      {label}
    </Button>
  );
}
const workflowTabKey = (ctx: ViewProps["ctx"]) => ctx.activeTab?.key ?? hashHref(...(ctx.route ?? []));
export function WorkflowPage(props: ViewProps) {
  const { ctx, b, page, id } = props;
  const Header = ctx.component<UiPageHeaderProps>("ui.page-header");
  const mode = modeOf(ctx.route);
  const rule = page.data?.rules.find((r) => fText(r, b.ruleFields?.id) === id);
  const title = rule ? workflowTitle(rule, b) : t("title");
  const runId = ctx.route?.[3];
  const heading = headerTitle(title, mode, runId);
  const tabKey = workflowTabKey(ctx);
  useEffect(() => {
    ctx.setPageTitle?.(tabKey, heading);
  }, [ctx.setPageTitle, tabKey, heading]);
  return mode === "details" && runId ? (
    <RunDetails key={runId} ctx={ctx} b={b} page={page} id={id} rule={rule} runId={runId} />
  ) : (
    <>
      <Header
        title={heading}
        {...(mode === "run"
          ? { titleStyle: "sans", compact: true, actionsFirstOnMobile: true, className: "mb-4" }
          : {})}
        actions={<BackAction ctx={ctx} prefix={ctx.route?.[0]} id={id} mode={mode} />}
      />
      <WorkflowContent props={props} rule={rule} mode={mode} />
    </>
  );
}
