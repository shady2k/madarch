import { useEffect, useState, type ReactElement } from "react";
import type { UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { hasOperation, propString, readPagedRows, readRecordDetail, readStagesForMilestone, type Row } from "./data.ts";
import { t } from "./messages.ts";
import { Criteria, TaskProgress } from "./progress.tsx";

interface MilestoneState {
  readonly tasks?: readonly Row[] | null;
  readonly entity?: Row | null;
  readonly stages?: readonly Row[];
}

function useMilestoneData(
  context: UiComponentContext,
  id: string,
  entityKind: string,
  taskOperation: string,
  stageOperation: string,
  revision: number | undefined,
): MilestoneState {
  const [state, setState] = useState<MilestoneState>({});
  useEffect(() => {
    const controller = new AbortController();
    const onAbort = () => {
      controller.abort();
    };
    context.signal.addEventListener("abort", onAbort, { once: true });
    if (!hasOperation(context, taskOperation)) {
      setState({ tasks: null, entity: null, stages: [] });
      return () => {
        context.signal.removeEventListener("abort", onAbort);
      };
    }
    void Promise.all([
      readPagedRows(context, taskOperation, { partOf: id }, controller.signal, "task"),
      readRecordDetail(context, entityKind, id, controller.signal).catch(() => null),
      readStagesForMilestone(context, stageOperation, id, controller.signal).catch(() => []),
    ]).then(
      ([tasks, detail, stages]) => {
        if (!controller.signal.aborted) setState({ tasks, entity: detail?.entity ?? null, stages });
      },
      () => {
        if (!controller.signal.aborted) setState({ tasks: null, entity: null, stages: [] });
      },
    );
    return () => {
      controller.abort();
      context.signal.removeEventListener("abort", onAbort);
    };
  }, [context, id, entityKind, taskOperation, stageOperation, revision]);
  return state;
}

function StageList({ stages }: { stages: readonly Row[] | undefined }): ReactElement | null {
  if (!stages?.length) return null;
  return (
    <section aria-label={t("stages")} className="flex flex-wrap gap-2 text-small text-secondary">
      {stages.map((stage) => (
        <span key={String(stage.id)} className="rounded border border-line px-2 py-0.5 text-ink">
          {typeof stage.title === "string" && stage.title ? stage.title : String(stage.id)}
        </span>
      ))}
    </section>
  );
}

function WorkTasksSection(p: {
  context: UiComponentContext;
  taskOperation: string;
  tasks: readonly Row[] | null | undefined;
}): ReactElement {
  const Collection = p.context.component("view.collection");
  if (p.tasks) {
    return (
      <>
        <TaskProgress context={p.context} taskOperation={p.taskOperation} tasks={p.tasks} />
        <Collection operation={p.taskOperation} rows={p.tasks} />
      </>
    );
  }
  const available = hasOperation(p.context, p.taskOperation);
  return (
    <p className="m-0 text-small text-muted">
      {p.tasks === undefined && available ? t("loading") : t("tasks-unavailable")}
    </p>
  );
}

function DueDate({ value }: { value: unknown }): ReactElement | null {
  if (typeof value !== "string" || !value) return null;
  return <p className="m-0 text-small text-secondary">{t("due-date", { date: value })}</p>;
}

export interface MilestoneWorkProps {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly entityKind?: string;
  readonly taskOperation?: string;
  readonly stageOperation?: string;
  readonly criteria?: unknown;
  readonly criterion?: unknown;
  readonly date?: unknown;
  readonly revision?: number;
}

function resolveWorkFields(p: MilestoneWorkProps, entity: Row | null | undefined) {
  return {
    criteria: p.criteria ?? entity?.criteria,
    criterion: p.criterion ?? entity?.criterion,
    dueDate: p.date ?? entity?.target_date,
  };
}

export function MilestoneWork(p: MilestoneWorkProps): ReactElement {
  const taskOperation = p.taskOperation ?? "task.list";
  const entityKind = p.entityKind ?? "milestone";
  const stageOperation = p.stageOperation ?? "stage.list";
  const { tasks, entity, stages } = useMilestoneData(
    p.context,
    p.id,
    entityKind,
    taskOperation,
    stageOperation,
    p.revision,
  );
  const fields = resolveWorkFields(p, entity);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Criteria context={p.context} criteria={fields.criteria} criterion={fields.criterion} />
      <DueDate value={fields.dueDate} />
      <StageList stages={stages} />
      <WorkTasksSection context={p.context} taskOperation={taskOperation} tasks={tasks} />
    </div>
  );
}

export default function MilestoneWorkExtension({ context, props }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  if (!card) return null;
  const taskOperation = propString(props ?? context.props, "taskOperation", "task.list");
  const stageOperation = propString(props ?? context.props, "stageOperation", "stage.list");
  return (
    <MilestoneWork
      context={context}
      id={card.id}
      entityKind={card.entityKind}
      taskOperation={taskOperation}
      stageOperation={stageOperation}
      {...(card.revision !== undefined ? { revision: card.revision } : {})}
    />
  );
}
