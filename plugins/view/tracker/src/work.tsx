import type { ReactElement } from "react";
import type { UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import {
  fieldValue,
  hasOperation,
  propString,
  propStringList,
  readPagedRows,
  readRecordDetail,
  readStagesForMilestone,
  rowLabel,
  useAsyncState,
  type Row,
} from "./data.ts";
import { t } from "./messages.ts";
import { Criteria, TaskProgress } from "./progress.tsx";

const KEYS = [
  "taskOperation",
  "stageOperation",
  "taskEntityType",
  "parentRelation",
  "statusField",
  "orderField",
  "criteriaField",
  "criterionField",
  "dueDateField",
] as const;
interface MilestoneState {
  readonly tasks?: readonly Row[] | null;
  readonly entity?: Row | null;
  readonly stages?: readonly Row[];
}
type WorkFields = Partial<Record<(typeof KEYS)[number] | "entityKind", string>>;
type MilestoneWorkProps = WorkFields & {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly titleFields?: readonly string[];
  readonly criteria?: unknown;
  readonly criterion?: unknown;
  readonly date?: unknown;
  readonly revision?: number;
};
const str = (v: string | undefined) => v ?? "";

async function loadMilestoneData(p: MilestoneWorkProps, signal: AbortSignal): Promise<MilestoneState> {
  const [taskOp, rel] = [str(p.taskOperation), str(p.parentRelation)];
  const [tasks, detail, stages] = await Promise.all([
    readPagedRows(p.context, taskOp, rel ? { [rel]: p.id } : {}, signal, p.taskEntityType || undefined),
    readRecordDetail(p.context, str(p.entityKind), p.id, signal).catch(() => null),
    readStagesForMilestone(
      p.context,
      str(p.stageOperation),
      rel,
      p.id,
      str(p.orderField),
      p.titleFields ?? [],
      signal,
    ).catch(() => []),
  ]);
  return { tasks, entity: detail?.entity ?? null, stages };
}

function useMilestoneData(p: MilestoneWorkProps): MilestoneState {
  const key = `${p.id}:${str(p.entityKind)}:${str(p.taskOperation)}:${str(p.stageOperation)}:${str(p.parentRelation)}:${String(p.revision ?? "")}`;
  const empty = (): MilestoneState => ({ tasks: null, entity: null, stages: [] });
  return useAsyncState<MilestoneState>(
    p.context.signal,
    key,
    {},
    (signal) =>
      hasOperation(p.context, str(p.taskOperation)) ? loadMilestoneData(p, signal) : Promise.resolve(empty()),
    empty,
  );
}

function WorkBody(p: {
  props: MilestoneWorkProps;
  tasks: readonly Row[] | null | undefined;
  stages: readonly Row[] | undefined;
}): ReactElement {
  const Collection = p.props.context.component("view.collection");
  const taskOp = str(p.props.taskOperation);
  const loading = p.tasks === undefined && hasOperation(p.props.context, taskOp);
  return (
    <>
      {p.stages?.length ? (
        <section aria-label={t("stages")} className="flex flex-wrap gap-2 text-small text-secondary">
          {p.stages.map((st) => (
            <span key={String(st.id)} className="rounded border border-line px-2 py-0.5 text-ink">
              {rowLabel(st, p.props.titleFields ?? [])}
            </span>
          ))}
        </section>
      ) : null}
      {p.tasks ? (
        <>
          <TaskProgress
            context={p.props.context}
            taskOperation={taskOp}
            tasks={p.tasks}
            statusField={str(p.props.statusField)}
            enumPrefix={str(p.props.taskEntityType)}
          />
          <Collection operation={taskOp} rows={p.tasks} />
        </>
      ) : (
        <p className="m-0 text-small text-muted">{loading ? t("loading") : t("tasks-unavailable")}</p>
      )}
    </>
  );
}

export function MilestoneWork(p: MilestoneWorkProps): ReactElement {
  const { tasks, entity, stages } = useMilestoneData(p);
  const dueDate = p.date ?? fieldValue(entity, p.dueDateField);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Criteria
        context={p.context}
        criteria={p.criteria ?? fieldValue(entity, p.criteriaField)}
        criterion={p.criterion ?? fieldValue(entity, p.criterionField)}
      />
      {typeof dueDate === "string" && dueDate ? (
        <p className="m-0 text-small text-secondary">{t("due-date", { date: dueDate })}</p>
      ) : null}
      <WorkBody props={p} tasks={tasks} stages={stages} />
    </div>
  );
}

export default function MilestoneWorkExtension({ context, props }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  if (!card) return null;
  const m = props ?? context.props;
  const fields = Object.fromEntries(KEYS.map((k) => [k, propString(m, k)])) as WorkFields;
  const rev = card.revision !== undefined ? { revision: card.revision } : {};
  return (
    <MilestoneWork
      context={context}
      id={card.id}
      entityKind={card.entityKind}
      titleFields={propStringList(m, "titleFields")}
      {...fields}
      {...rev}
    />
  );
}
