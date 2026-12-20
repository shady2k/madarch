import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { StartRun } from "./start-run.tsx";

const STATUSES = new Map<string, () => string>([
  ["completed", () => t("completed")],
  ["partial", () => t("partial")],
  ["failed", () => t("failed")],
  ["cancelled", () => t("cancelled")],
]);
const OPERATION = "fill.status";

function useRunStatus(context: UiComponentContext, enabled: boolean) {
  const [status, setStatus] = useState<Record<string, unknown> | null>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const result = await context.invoke(OPERATION, {}, signal).catch(() => null);
      if (signal.aborted) return;
      setStatus(record(result) ?? null);
      timer = setTimeout(() => {
        void load();
      }, 3000);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [context, enabled]);
  return status;
}

function LatestRun({ run, context }: { run: Record<string, unknown>; context: UiComponentContext }): ReactElement {
  const Card = context.component("ui.card");
  const status = run.status;
  const label = (typeof status === "string" ? STATUSES.get(status)?.() : undefined) ?? t("unknown");
  return (
    <Card
      title={t("last")}
      meta={run.runId}
      badge={label}
      description={t("facts", { nodes: String(run.nodesWritten), edges: String(run.edgesWritten) })}
    />
  );
}

function RunStatus({
  status,
  context,
}: {
  readonly status: Record<string, unknown>;
  readonly context: UiComponentContext;
}): ReactElement {
  const run = record(status.lastRun);
  return (
    <>
      {status.running === true ? <p role="status">{t("running")}</p> : null}
      {run ? <LatestRun run={run} context={context} /> : null}
      {!run && status.running !== true ? <p>{t("empty")}</p> : null}
    </>
  );
}

export default function Runs({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Skeleton = context.component("ui.skeleton");
  const enabled = context.operations.some(({ name }) => name === OPERATION);
  const status = useRunStatus(context, enabled);
  return (
    <section>
      <PageHeader title={t("title")} />
      <StartRun context={context} />
      {!enabled || status === null ? <p role="status">{t("unavailable")}</p> : null}
      {enabled && status === undefined ? <Skeleton label={t("loading")} /> : null}
      {status ? <RunStatus status={status} context={context} /> : null}
    </section>
  );
}
