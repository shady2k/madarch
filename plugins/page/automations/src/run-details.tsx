import { fillProducersOperation, fillStatusOperation } from "@madarch/contract-fill";
import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
  jsonObject,
  type JsonValue,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { useRunEvents } from "./run-events.ts";
import { restartAction, stopAction } from "./run-details-actions.ts";
import { rowsOf, rowText } from "./run-progress-parse.ts";
import { buildRunProgressSnapshot } from "./run-progress-snapshot.ts";
import { RunProgress } from "./run-progress.tsx";
import { available, workflowTitle, type Bindings, type Row } from "./rows.tsx";
import type { Page } from "./model.ts";

type Json = JsonValue | undefined;

type RunState =
  | { readonly phase: "loading" }
  | { readonly phase: "missing" }
  | { readonly phase: "error"; readonly message: string }
  | { readonly phase: "ready"; readonly run: Row; readonly progress: readonly Row[]; readonly fill?: Row };
type ReadyState = Extract<RunState, { readonly phase: "ready" }>;
const isAborted = (signal: AbortSignal) => signal.aborted;
async function fetchFillReport(invoke: UiComponentContext["invoke"], runId: string, signal: AbortSignal) {
  try {
    const { report } = await fillStatusOperation.call(
      { invoke: (name, input) => invoke(name, input, signal) },
      { runId },
    );
    return jsonObject(report);
  } catch {
    return undefined;
  }
}
async function loadRunState(
  invoke: UiComponentContext["invoke"],
  fillStatus: boolean,
  runGet: string,
  runId: string,
  signal: AbortSignal,
): Promise<RunState> {
  try {
    const snapshot = jsonObject((await invoke(runGet, { id: runId }, signal)) as Json);
    const run = jsonObject(snapshot?.run);
    if (!run) return { phase: "missing" };
    const progress = rowsOf(snapshot?.progress);
    const fill = fillStatus ? await fetchFillReport(invoke, runId, signal) : undefined;
    return { phase: "ready", run, progress, ...(fill ? { fill } : {}) };
  } catch {
    return { phase: "error", message: t("run-load-error") };
  }
}
function useRunDetails(ctx: UiComponentContext, runGet: string | undefined, runId: string) {
  const [state, setState] = useState<RunState>({ phase: "loading" });
  const [reloadKey, reload] = useState(0);
  const refresh = () => {
    reload((value) => value + 1);
  };
  const { invoke, signal: scope, subscribeEvent } = ctx;
  const op = available(ctx, runGet) ? runGet : undefined;
  const fillStatus = available(ctx, fillStatusOperation.name);
  useRunEvents(op ? subscribeEvent : undefined, scope, reload, runId);
  useEffect(() => {
    if (!runId || !op) {
      setState({ phase: "error", message: t("run-unavailable") });
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([scope, controller.signal]);
    setState((current) => (current.phase === "ready" ? current : { phase: "loading" }));
    void loadRunState(invoke, fillStatus, op, runId, signal).then((next) => {
      if (!isAborted(signal)) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [invoke, scope, op, fillStatus, runId, reloadKey]);
  return { state, refresh };
}
function useProducerCatalog(ctx: UiComponentContext) {
  const { invoke, signal: scope } = ctx;
  const enabled = available(ctx, fillProducersOperation.name);
  const [catalog, setCatalog] = useState<{ scope: AbortSignal; items: ReadonlyMap<string, JsonValue> }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope, controller.signal]);
    void fillProducersOperation.call({ invoke: (name, input) => invoke(name, input, signal) }, {}).then(
      (response) => {
        if (signal.aborted) return;
        const items = new Map<string, JsonValue>();
        for (const row of rowsOf(response.items)) {
          const id = rowText(row, "id");
          if (id && row.locales) items.set(id, row.locales);
        }
        setCatalog({ scope, items });
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [enabled, invoke, scope]);
  return enabled && catalog?.scope === scope ? catalog.items : undefined;
}
function runsHrefOf(ctx: UiComponentContext, id: string): string {
  const prefix = ctx.route?.[0];
  return prefix ? hashHref(prefix, id) : hashHref();
}
function DetailsHeader(props: { ctx: UiComponentContext; title: string; id: string }): ReactElement {
  const Header = props.ctx.component<UiPageHeaderProps>("ui.page-header");
  const Button = props.ctx.component<UiButtonProps>("ui.button");
  return (
    <Header
      title={props.title}
      actions={
        <Button href={runsHrefOf(props.ctx, props.id)} variant="outline">
          {t("all-runs")}
        </Button>
      }
    />
  );
}
type ReadyProps = {
  readonly ctx: UiComponentContext;
  readonly b: Bindings;
  readonly page: Page;
  readonly rule: Row | undefined;
  readonly id: string;
  readonly runId: string;
  readonly state: ReadyState;
  readonly refresh: () => void;
};
function ReadyDetails(props: ReadyProps): ReactElement {
  const { ctx, b, page, rule, id, runId, state, refresh } = props;
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const producers = useProducerCatalog(ctx);
  const snapshot = buildRunProgressSnapshot({
    run: state.run,
    progress: state.progress,
    ...(producers && { producers }),
    fill: state.fill,
    rule,
    b,
    runId,
  });
  const base = { ctx, b, page, rule, id, refresh };
  const onStop = stopAction({ ...base, run: state.run, runId });
  const onRestart = restartAction({ ...base, prefix: ctx.route?.[0] });
  return (
    <>
      {page.failed ? <Alert variant="problem">{t("write-error")}</Alert> : null}
      <RunProgress
        context={ctx}
        snapshot={snapshot}
        runsHref={runsHrefOf(ctx, id)}
        {...(onStop ? { onStop } : {})}
        {...(onRestart ? { onRestart } : {})}
      />
    </>
  );
}
type PendingState = Exclude<RunState, ReadyState>;
function PendingDetails(props: {
  readonly ctx: UiComponentContext;
  readonly title: string;
  readonly id: string;
  readonly state: PendingState;
}): ReactElement {
  const PageLoading = props.ctx.component<UiPageLoadingProps>("ui.page-loading");
  const Alert = props.ctx.component<UiAlertProps>("ui.alert");
  const message =
    props.state.phase === "loading"
      ? null
      : props.state.phase === "missing"
        ? t("run-not-found")
        : props.state.message || t("run-load-error");
  return (
    <>
      <DetailsHeader ctx={props.ctx} title={props.title} id={props.id} />
      {props.state.phase === "loading" ? <PageLoading label={t("loading")} variant="strip" /> : null}
      {message ? <Alert variant={props.state.phase === "missing" ? "warning" : "problem"}>{message}</Alert> : null}
    </>
  );
}
export function RunDetails(props: {
  readonly ctx: UiComponentContext;
  readonly b: Bindings;
  readonly page: Page;
  readonly id: string;
  readonly rule: Row | undefined;
  readonly runId: string;
}): ReactElement {
  const { ctx, b, page, rule, id, runId } = props;
  const { state, refresh } = useRunDetails(ctx, b.operations?.run?.get, runId);
  if (state.phase === "ready") {
    return (
      <ReadyDetails ctx={ctx} b={b} page={page} rule={rule} id={id} runId={runId} state={state} refresh={refresh} />
    );
  }
  const title = rule ? `${workflowTitle(rule, b)} · ${t("run-details")}` : t("run-details");
  return <PendingDetails ctx={ctx} title={title} id={id} state={state} />;
}
