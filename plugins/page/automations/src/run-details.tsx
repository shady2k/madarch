import { useRunEvents } from "./run-events.ts";
import { useEffect, useState, type ReactNode } from "react";
import {
  record,
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiSkeletonProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { durationText, formatDate } from "./table-view.ts";
import { available, fText, isCancellable, runStatusOf, statusText, type Bindings, type Row } from "./rows.tsx";
import type { Page } from "./model.ts";

type RunState =
  | { readonly phase: "loading" }
  | { readonly phase: "missing" }
  | { readonly phase: "error"; readonly message: string }
  | { readonly phase: "ready"; readonly run: Row; readonly progress: readonly Row[]; readonly fill?: Row };

type DefinitionItem = {
  readonly id: string;
  readonly label: string;
  readonly value: unknown;
  readonly mono?: boolean;
};

const arrayOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const rowsOf = (value: unknown): readonly Row[] =>
  arrayOf(value)
    .map(record)
    .filter((item): item is Row => item !== undefined);
const dateText = (raw: string) => formatDate(raw) || "—";
const countText = (value: unknown): string => {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value ? value : "—";
};
const isAborted = (signal: AbortSignal) => signal.aborted;

function actorText(run: Row): string {
  const audit = record(run.audit);
  const actor = record(audit?.actor);
  const name = fText(actor, "name") || fText(actor, "id");
  const via = fText(audit, "via");
  return [name, via].filter(Boolean).join(" · ") || "—";
}
function scheduleText(trigger: Row): string {
  const cron = fText(trigger, "cron");
  const zone = fText(trigger, "timeZone");
  const at = fText(trigger, "scheduledAt");
  const head = [cron, zone].filter(Boolean).join(" · ");
  return [head, at ? dateText(at) : ""].filter(Boolean).join(" · ") || t("schedule");
}
function triggerText(b: Bindings, run: Row): string {
  const trigger = record(run[b.ruleFields?.trigger ?? ""]);
  const kind = fText(trigger, "kind");
  if (kind === "schedule") return scheduleText(trigger ?? {});
  if (kind === "event") return fText(trigger, "topic") || t("event");
  return t("row-manual");
}
function ruleInput(b: Bindings, rule: Row | undefined): Row {
  return record(rule?.[b.ruleFields?.input ?? "input"]) ?? {};
}
function sourceText(b: Bindings, rule: Row | undefined): string {
  const source = record(ruleInput(b, rule).source);
  if (!source) return "—";
  const parts = [fText(source, "repository"), fText(source, "path"), fText(source, "kind"), fText(source, "revision")];
  return parts.filter(Boolean).join(" · ") || "—";
}
function kindsText(b: Bindings, rule: Row | undefined): string {
  const kinds = arrayOf(ruleInput(b, rule).kinds).filter((kind): kind is string => typeof kind === "string");
  return kinds.length ? kinds.join(", ") : t("all-types");
}
function phaseLabel(value: unknown): string {
  const phase = fText(record(value), "phase");
  if (phase === "executing") return t("phase-executing");
  return phase || "—";
}
function progressLabel(event: Row): string {
  const kind = fText(event, "kind");
  const detail = kind === "usage" ? t("tokens") : phaseLabel(event.value);
  const at = fText(event, "at");
  return [at ? dateText(at) : "", detail].filter((part) => part && part !== "—").join(" · ");
}
function progressValue(event: Row): string {
  return JSON.stringify(event.value ?? null, null, 2);
}
function lastValue(progress: readonly Row[], kind: string): Row | undefined {
  return [...progress].reverse().find((event) => fText(event, "kind") === kind);
}
function tokenCount(value: unknown): string {
  const usage = record(value);
  return usage && typeof usage.totalTokens === "number" ? String(usage.totalTokens) : "—";
}
function progressItems(progress: readonly Row[]): readonly DefinitionItem[] {
  const phase = phaseLabel(lastValue(progress, "progress")?.value);
  return [
    { id: "events", label: t("progress-events"), value: String(progress.length) },
    { id: "phase", label: t("phase"), value: phase },
    { id: "tokens", label: t("tokens"), value: tokenCount(lastValue(progress, "usage")?.value) },
  ];
}
function runFacts(b: Bindings, rule: Row | undefined, run: Row): readonly DefinitionItem[] {
  const started = fText(run, b.runFields?.startedAt);
  const finished = fText(run, b.runFields?.finishedAt);
  const error = fText(run, b.runFields?.error);
  return [
    ...(error ? [{ id: "error", label: t("error-reason"), value: error }] : []),
    { id: "duration", label: t("duration"), value: durationText(started, finished) },
    { id: "started", label: t("started"), value: dateText(started) },
    { id: "finished", label: t("finished"), value: finished ? dateText(finished) : t("in-progress") },
    { id: "initiator", label: t("initiator"), value: actorText(run) },
    { id: "trigger", label: t("trigger"), value: triggerText(b, run) },
    { id: "source", label: t("source"), value: sourceText(b, rule) },
    { id: "entity-types", label: t("entity-types"), value: kindsText(b, rule) },
  ];
}
function badStatus(status: string): boolean {
  return status === "failed" || status === "partial";
}
function producerLabel(b: Bindings, producer: Row): string {
  const name = fText(producer, "producerId") || t("producer");
  const nodes = countText(producer.nodes);
  const edges = countText(producer.edges);
  return `${name} · ${statusText(b, fText(producer, "status"))} · ${nodes}/${edges}`;
}
function fillItems(b: Bindings, fill: Row): readonly DefinitionItem[] {
  const skipped = arrayOf(fill.skippedKinds).join(", ") || "—";
  return [
    { id: "fill-status", label: t("status"), value: statusText(b, fText(fill, "status")) },
    { id: "nodes", label: t("written-nodes"), value: countText(fill.nodesWritten) },
    { id: "edges", label: t("written-edges"), value: countText(fill.edgesWritten) },
    { id: "commit", label: t("commit"), value: fText(fill, "commitSha") || "—", mono: true },
    { id: "tokens", label: t("tokens"), value: tokenCount(fill.usage) },
    { id: "skipped", label: t("skipped-kinds"), value: skipped },
  ];
}

function ProgressValue({ event }: { readonly event: Row }) {
  return (
    <pre className="m-0 whitespace-pre-wrap break-words font-mono text-meta text-secondary">{progressValue(event)}</pre>
  );
}
function ProgressRow({ ctx, event }: { readonly ctx: UiComponentContext; readonly event: Row }) {
  const Disclosure = ctx.component("ui.disclosure");
  return (
    <Disclosure label={progressLabel(event)}>
      <ProgressValue event={event} />
    </Disclosure>
  );
}
function ProgressCard({ ctx, progress }: { readonly ctx: UiComponentContext; readonly progress: readonly Row[] }) {
  const Card = ctx.component("ui.card");
  const DefinitionList = ctx.component("ui.definition-list");
  return (
    <Card
      title={t("progress")}
      variant="reading"
      content={
        <div className="flex flex-col gap-2">
          <DefinitionList items={progressItems(progress)} variant="compact" />
          {progress.length ? (
            progress.map((event, index) => (
              <ProgressRow
                key={`${fText(event, "sequence") || String(index)}-${fText(event, "kind")}`}
                ctx={ctx}
                event={event}
              />
            ))
          ) : (
            <p className="m-0 text-small text-secondary">{t("no-progress")}</p>
          )}
        </div>
      }
    />
  );
}
function FillProblems({ rows }: { readonly rows: readonly Row[] }) {
  if (!rows.length) return null;
  return (
    <ul className="m-0 list-disc pl-5 text-small text-secondary">
      {rows.map((problem, index) => (
        <li key={`${fText(problem, "producerId")}-${String(index)}`} className="break-words">
          {[fText(problem, "producerId"), fText(problem, "path"), fText(problem, "message")]
            .filter(Boolean)
            .join(" · ")}
        </li>
      ))}
    </ul>
  );
}
function ProducerDetail({
  ctx,
  b,
  producer,
}: {
  readonly ctx: UiComponentContext;
  readonly b: Bindings;
  readonly producer: Row;
}) {
  const Disclosure = ctx.component("ui.disclosure");
  const Badge = ctx.component<UiBadgeProps>("ui.badge");
  const status = fText(producer, "status");
  const variant = badStatus(status) ? "attention" : "neutral";
  return (
    <Disclosure label={producerLabel(b, producer)}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={variant}>{statusText(b, status)}</Badge>
          <span className="text-meta text-secondary">
            {t("written-nodes")}: {countText(producer.nodes)} · {t("written-edges")}: {countText(producer.edges)}
          </span>
        </div>
        {producer.error ? <p className="m-0 text-small text-ink">{fText(producer, "error")}</p> : null}
        <FillProblems rows={rowsOf(producer.problems)} />
      </div>
    </Disclosure>
  );
}
function planNodeBadge(status: string): string {
  if (
    status === "pending" ||
    status === "waiting" ||
    status === "running" ||
    status === "done" ||
    status === "skipped" ||
    status === "failed"
  ) {
    return t(`plan-${status}`);
  }
  return status || t("unknown");
}
function planNodeReason(reason: string): string {
  if (reason === "gap") return t("plan-reason-gap");
  if (reason === "dependency") return t("plan-reason-dependency");
  if (reason === "split") return t("plan-reason-split");
  return "";
}
function FillDiagnostics({ rows }: { readonly rows: readonly Row[] }) {
  if (!rows.length) return null;
  return (
    <ul className="m-0 list-disc pl-5 text-small text-secondary">
      {rows.map((diag, index) => (
        <li key={`${fText(diag, "code")}-${fText(diag, "nodeId")}-${String(index)}`} className="break-words">
          {[fText(diag, "code"), fText(diag, "nodeId") || fText(diag, "kind"), fText(diag, "message")]
            .filter(Boolean)
            .join(" · ")}
        </li>
      ))}
    </ul>
  );
}
function PlanNodeDetail({ ctx, node }: { readonly ctx: UiComponentContext; readonly node: Row }) {
  const Badge = ctx.component<UiBadgeProps>("ui.badge");
  const status = fText(node, "status");
  const reason = planNodeReason(fText(node, "reason"));
  const requiresAi = node.requiresAi === true;
  const skipReason = fText(node, "skipReason");
  const error = fText(node, "error");
  const detail = [fText(node, "pluginName"), reason, skipReason, error].filter(Boolean).join(" · ");
  return (
    <div className="flex flex-col gap-1 border-t border-line pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-small font-medium text-ink">{fText(node, "title") || fText(node, "id")}</span>
        <Badge variant={badStatus(status) ? "attention" : "neutral"}>{planNodeBadge(status)}</Badge>
        {requiresAi ? <Badge variant="attention">{t("plan-requires-ai")}</Badge> : null}
      </div>
      {detail ? <p className="m-0 text-meta text-secondary">{detail}</p> : null}
    </div>
  );
}
function FillPlanNodes({ ctx, nodes }: { readonly ctx: UiComponentContext; readonly nodes: readonly Row[] }) {
  if (!nodes.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-meta font-medium text-secondary">{t("run-plan")}</p>
      {nodes.map((node, index) => (
        <PlanNodeDetail key={`${fText(node, "id")}-${String(index)}`} ctx={ctx} node={node} />
      ))}
    </div>
  );
}
function FillReport({ ctx, b, fill }: { readonly ctx: UiComponentContext; readonly b: Bindings; readonly fill: Row }) {
  const Card = ctx.component("ui.card");
  const DefinitionList = ctx.component("ui.definition-list");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const diagnostics = rowsOf(fill.diagnostics);
  const problems = rowsOf(fill.problems);
  return (
    <Card
      title={t("fill-report")}
      badge={statusText(b, fText(fill, "status"))}
      variant="reading"
      content={
        <div className="flex flex-col gap-2">
          <DefinitionList items={fillItems(b, fill)} />
          {diagnostics.length ? (
            <Alert variant="warning" title={t("plan-diagnostics")}>
              <FillDiagnostics rows={diagnostics} />
            </Alert>
          ) : null}
          {problems.length ? (
            <Alert variant="problem" title={t("problems")}>
              <FillProblems rows={problems} />
            </Alert>
          ) : null}
          <FillPlanNodes ctx={ctx} nodes={rowsOf(fill.nodes)} />
          {rowsOf(fill.producers).map((producer, index) => (
            <ProducerDetail
              key={`${fText(producer, "producerId")}-${String(index)}`}
              ctx={ctx}
              b={b}
              producer={producer}
            />
          ))}
        </div>
      }
    />
  );
}
function RunActions(props: {
  readonly ctx: UiComponentContext;
  readonly page: Page;
  readonly runCancel: string | undefined;
  readonly canCancel: boolean;
  readonly runId: string;
  readonly reload: (fn: (n: number) => number) => void;
}) {
  const { ctx, page, runCancel, canCancel, runId, reload } = props;
  const Button = ctx.component<UiButtonProps>("ui.button");
  const refresh = () => {
    reload((n) => n + 1);
  };
  const cancel = () => {
    if (!runCancel) return;
    void page.invokeResult(runCancel, { id: runId }).then((result) => {
      if (result.ok) refresh();
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={page.pending} onClick={refresh}>
        {t("refresh")}
      </Button>
      {canCancel ? (
        <Button variant="outline" size="sm" disabled={page.pending} onClick={cancel}>
          {t("cancel")}
        </Button>
      ) : null}
    </div>
  );
}
function runMetaItems(
  ctx: UiComponentContext,
  b: Bindings,
  rule: Row | undefined,
  run: Row,
): readonly DefinitionItem[] {
  const Badge = ctx.component<UiBadgeProps>("ui.badge");
  const rawStatus = runStatusOf(b, run);
  const status = statusText(b, rawStatus);
  const variant = b.runStatus?.variants?.[rawStatus] ?? "neutral";
  return [
    {
      id: "status",
      label: t("status"),
      value: (
        <Badge variant={variant} status>
          {status}
        </Badge>
      ),
    },
    ...runFacts(b, rule, run),
  ];
}
function canCancelRun(ctx: UiComponentContext, b: Bindings, run: Row): boolean {
  return available(ctx, b.operations?.run?.cancel) && isCancellable(b, runStatusOf(b, run));
}
function RunMeta(props: {
  readonly ctx: UiComponentContext;
  readonly b: Bindings;
  readonly page: Page;
  readonly rule: Row | undefined;
  readonly run: Row;
  readonly runId: string;
  readonly reload: (fn: (n: number) => number) => void;
}) {
  const { ctx, b, page, rule, run, runId, reload } = props;
  const Card = ctx.component("ui.card");
  const DefinitionList = ctx.component("ui.definition-list");
  return (
    <Card
      title={fText(run, b.runFields?.name) || runId}
      variant="reading"
      content={
        <div className="flex flex-col gap-3">
          <RunActions
            ctx={ctx}
            page={page}
            runCancel={b.operations?.run?.cancel}
            canCancel={canCancelRun(ctx, b, run)}
            runId={runId}
            reload={reload}
          />
          <DefinitionList items={runMetaItems(ctx, b, rule, run)} />
        </div>
      }
    />
  );
}
async function fetchFillReport(
  invoke: UiComponentContext["invoke"],
  runId: string,
  signal: AbortSignal,
): Promise<Row | undefined> {
  try {
    const status = await invoke("fill.status", { runId }, signal);
    return record(record(status)?.report);
  } catch {
    return undefined;
  }
}
const loadError = (error: unknown) => (error instanceof Error ? error.message : "") || t("run-load-error");
async function loadRunState(
  invoke: UiComponentContext["invoke"],
  fillStatus: boolean,
  runGet: string,
  runId: string,
  signal: AbortSignal,
): Promise<RunState> {
  try {
    const result = await invoke(runGet, { id: runId }, signal);
    const snapshot = record(result);
    const run = record(snapshot?.run);
    if (!run) return { phase: "missing" };
    const progress = rowsOf(snapshot?.progress);
    const fill = fillStatus ? await fetchFillReport(invoke, runId, signal) : undefined;
    return { phase: "ready", run, progress, ...(fill && { fill }) };
  } catch (error) {
    const message = loadError(error);
    return { phase: "error", message };
  }
}
function useRunDetails(ctx: UiComponentContext, runGet: string | undefined, runId: string) {
  const [state, setState] = useState<RunState>({ phase: "loading" });
  const [reloadKey, reload] = useState(0);
  const { invoke, signal: scope, subscribeEvent } = ctx;
  const op = available(ctx, runGet) ? runGet : undefined;
  const fillStatus = available(ctx, "fill.status");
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
  return { state, reload };
}
function RunContent(props: {
  readonly ctx: UiComponentContext;
  readonly b: Bindings;
  readonly page: Page;
  readonly rule: Row | undefined;
  readonly runId: string;
  readonly state: Extract<RunState, { readonly phase: "ready" }>;
  readonly reload: (fn: (n: number) => number) => void;
}) {
  const { ctx, b, page, rule, runId, state, reload } = props;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <RunMeta ctx={ctx} b={b} page={page} rule={rule} run={state.run} runId={runId} reload={reload} />
      <ProgressCard ctx={ctx} progress={state.progress} />
      {state.fill ? <FillReport ctx={ctx} b={b} fill={state.fill} /> : null}
    </div>
  );
}
function RunAlert({
  ctx,
  variant,
  children,
}: {
  readonly ctx: UiComponentContext;
  readonly variant: "warning" | "problem";
  readonly children: ReactNode;
}) {
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  return <Alert variant={variant}>{children}</Alert>;
}
export function RunDetails(props: {
  readonly ctx: UiComponentContext;
  readonly b: Bindings;
  readonly page: Page;
  readonly id: string;
  readonly rule: Row | undefined;
  readonly runId: string;
}) {
  const { ctx, b, page, rule, runId } = props;
  const { state, reload } = useRunDetails(ctx, b.operations?.run?.get, runId);
  const Skeleton = ctx.component<UiSkeletonProps>("ui.skeleton");
  if (state.phase === "loading") return <Skeleton label={t("loading")} />;
  if (state.phase === "missing")
    return (
      <RunAlert ctx={ctx} variant="warning">
        {t("run-not-found")}
      </RunAlert>
    );
  if (state.phase === "error")
    return (
      <RunAlert ctx={ctx} variant="problem">
        {state.message || t("run-load-error")}
      </RunAlert>
    );
  return <RunContent ctx={ctx} b={b} page={page} rule={rule} runId={runId} state={state} reload={reload} />;
}
