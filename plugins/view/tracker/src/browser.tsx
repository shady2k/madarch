import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiAlertProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { findListDescriptor, hasOperation, propString, readPagedRows, type Row } from "./data.ts";
import { t } from "./messages.ts";
import { TaskProgress } from "./progress.tsx";

interface TrackerState {
  readonly tasks?: readonly Row[] | null;
  readonly milestones: readonly Row[];
  readonly error?: string;
}

function useTrackerOverview(context: UiComponentContext, taskOperation: string, milestoneOp: string | undefined) {
  const [state, setState] = useState<TrackerState>({ milestones: [] });
  useEffect(() => {
    const controller = new AbortController();
    const onAbort = () => {
      controller.abort();
    };
    context.signal.addEventListener("abort", onAbort, { once: true });
    if (!hasOperation(context, taskOperation)) {
      setState({ tasks: null, milestones: [], error: t("tasks-unavailable") });
      return () => {
        context.signal.removeEventListener("abort", onAbort);
      };
    }
    const loadMilestones = milestoneOp
      ? readPagedRows(context, milestoneOp, {}, controller.signal).catch(() => [])
      : Promise.resolve<Row[]>([]);
    void Promise.all([readPagedRows(context, taskOperation, {}, controller.signal, "task"), loadMilestones]).then(
      ([tasks, milestones]) => {
        if (!controller.signal.aborted) setState({ tasks, milestones });
      },
      () => {
        if (!controller.signal.aborted) setState({ tasks: null, milestones: [], error: t("tasks-unavailable") });
      },
    );
    return () => {
      controller.abort();
      context.signal.removeEventListener("abort", onAbort);
    };
  }, [context, taskOperation, milestoneOp]);
  return state;
}

function milestoneTitle(row: Row): string {
  const title = row.name ?? row.title ?? row.id;
  if (typeof title === "string" && title.trim()) return title;
  return typeof row.id === "string" ? row.id : "";
}

function MilestoneLinks({
  milestones,
  milestoneOp,
}: {
  milestones: readonly Row[];
  milestoneOp: string | undefined;
}): ReactElement | null {
  if (!milestoneOp || !milestones.length) return null;
  return (
    <section aria-label={t("milestones")} className="flex flex-col gap-2">
      <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
        {t("milestones")}
      </h2>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {milestones.map((row) => {
          const id = typeof row.id === "string" ? row.id : "";
          if (!id) return null;
          return (
            <li key={id}>
              <a
                href={hashHref("collection", milestoneOp, id)}
                className="inline-flex items-center rounded border border-line bg-[var(--surface-soft)] px-3 py-1.5 text-small text-ink no-underline hover:bg-[var(--surface-hover)]"
              >
                {milestoneTitle(row)}
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function TrackerView({ context, props }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Collection = context.component("view.collection");
  const merged = props ?? context.props;
  const taskOperation = propString(merged, "taskOperation", "task.list");
  const milestoneKind = propString(merged, "milestoneKind", "milestone");
  const milestoneOp = findListDescriptor(context, milestoneKind)?.name;
  const { tasks, milestones, error } = useTrackerOverview(context, taskOperation, milestoneOp);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader title={t("title")} />
      <MilestoneLinks milestones={milestones} milestoneOp={milestoneOp} />
      {error ? (
        <Alert variant="problem">{error}</Alert>
      ) : tasks ? (
        <>
          <TaskProgress context={context} taskOperation={taskOperation} tasks={tasks} />
          <Collection operation={taskOperation} rows={tasks} />
        </>
      ) : (
        <p className="m-0 text-small text-muted">{t("loading")}</p>
      )}
    </div>
  );
}
