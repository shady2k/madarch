import type { ReactElement } from "react";
import {
  hashHref,
  type UiAlertProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import {
  findListDescriptor,
  hasOperation,
  propString,
  propStringList,
  readPagedRows,
  rowLabel,
  useAsyncState,
  type Row,
} from "./data.ts";
import { t } from "./messages.ts";
import { TaskProgress } from "./progress.tsx";

interface TrackerState {
  readonly tasks?: readonly Row[] | null;
  readonly milestones: readonly Row[];
  readonly error?: string;
}

function useTrackerOverview(ctx: UiComponentContext, taskOp: string, taskType: string, msOp: string | undefined) {
  const err = (): TrackerState => ({ tasks: null, milestones: [], error: t("tasks-unavailable") });
  return useAsyncState<TrackerState>(
    ctx.signal,
    `${taskOp}:${taskType}:${msOp ?? ""}`,
    { milestones: [] },
    async (signal) => {
      if (!hasOperation(ctx, taskOp)) return err();
      const loadMs = msOp ? readPagedRows(ctx, msOp, {}, signal).catch(() => []) : Promise.resolve<Row[]>([]);
      const [tasks, milestones] = await Promise.all([
        readPagedRows(ctx, taskOp, {}, signal, taskType || undefined),
        loadMs,
      ]);
      return { tasks, milestones };
    },
    err,
  );
}

function MilestoneLinks(p: {
  milestones: readonly Row[];
  op: string | undefined;
  titles: readonly string[];
}): ReactElement | null {
  if (!p.op || !p.milestones.length) return null;
  const op = p.op;
  return (
    <section aria-label={t("milestones")} className="flex flex-col gap-2">
      <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
        {t("milestones")}
      </h2>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {p.milestones.map((row) =>
          typeof row.id === "string" && row.id ? (
            <li key={row.id}>
              <a
                href={hashHref("collection", op, row.id)}
                className="inline-flex items-center rounded border border-line bg-[var(--surface-soft)] px-3 py-1.5 text-small text-ink no-underline hover:bg-[var(--surface-hover)]"
              >
                {rowLabel(row, p.titles)}
              </a>
            </li>
          ) : null,
        )}
      </ul>
    </section>
  );
}

function milestoneMeta(context: UiComponentContext, msKind: string, titles: readonly string[]) {
  const desc = findListDescriptor(context, msKind);
  const titleField = desc?.collection?.titleField;
  return { op: desc?.name, titles: titleField ? [titleField, ...titles] : titles };
}

export default function TrackerView({ context, props }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Collection = context.component("view.collection");
  const m = props ?? context.props;
  const [taskOp, msKind, taskType, statusField] = [
    propString(m, "taskOperation"),
    propString(m, "milestoneKind"),
    propString(m, "taskEntityType"),
    propString(m, "statusField"),
  ];
  const ms = milestoneMeta(context, msKind, propStringList(m, "titleFields"));
  const { tasks, milestones, error } = useTrackerOverview(context, taskOp, taskType, ms.op);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader title={t("title")} />
      <MilestoneLinks milestones={milestones} op={ms.op} titles={ms.titles} />
      {error ? (
        <Alert variant="problem">{error}</Alert>
      ) : tasks ? (
        <>
          <TaskProgress
            context={context}
            taskOperation={taskOp}
            tasks={tasks}
            statusField={statusField}
            enumPrefix={taskType}
          />
          <Collection operation={taskOp} rows={tasks} />
        </>
      ) : (
        <p className="m-0 text-small text-muted">{t("loading")}</p>
      )}
    </div>
  );
}
