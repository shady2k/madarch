import { useEffect, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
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
    (s) => (hasOperation(p.context, str(p.taskOperation)) ? loadMilestoneData(p, s) : Promise.resolve(empty())),
    empty,
  );
}

function useStageTasks(p: MilestoneWorkProps, stageId: string): readonly Row[] | null | undefined {
  const [taskOp, rel] = [str(p.taskOperation), str(p.parentRelation)];
  return useAsyncState<readonly Row[] | null | undefined>(
    p.context.signal,
    `${stageId}:${taskOp}:${rel}:${String(p.revision ?? "")}`,
    undefined,
    (signal) =>
      stageId && hasOperation(p.context, taskOp)
        ? readPagedRows(p.context, taskOp, rel ? { [rel]: stageId } : {}, signal, p.taskEntityType || undefined)
        : Promise.resolve(undefined),
    () => null,
  );
}

function StagePicker(p: {
  context: UiComponentContext;
  stages: readonly Row[];
  titleFields: readonly string[];
  selected: string;
  onSelect: (id: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const items = [
    { id: "", label: t("all-tasks") },
    ...p.stages.flatMap((st) =>
      typeof st.id === "string" && st.id ? [{ id: st.id, label: rowLabel(st, p.titleFields) }] : [],
    ),
  ];
  return (
    <div role="group" aria-label={t("stages")} className="flex flex-wrap gap-2">
      {items.map((item) => {
        const active = p.selected === item.id;
        return (
          <Button
            key={item.id || "__all"}
            type="button"
            variant={active ? "default" : "outline"}
            size="sm"
            aria-pressed={active}
            onClick={() => {
              p.onSelect(item.id && active ? "" : item.id);
            }}
          >
            {item.label}
          </Button>
        );
      })}
    </div>
  );
}

function WorkBody(p: {
  props: MilestoneWorkProps;
  tasks: readonly Row[] | null | undefined;
  stages: readonly Row[] | undefined;
}): ReactElement {
  const Collection = p.props.context.component("view.collection");
  const [selectedStage, setSelectedStage] = useState("");
  useEffect(() => {
    setSelectedStage("");
  }, [p.props.id]);
  const stageTasks = useStageTasks(p.props, selectedStage);
  const activeTasks = selectedStage ? stageTasks : p.tasks;
  const taskOp = str(p.props.taskOperation);
  const loading = activeTasks === undefined && hasOperation(p.props.context, taskOp);
  return (
    <>
      {p.stages?.length ? (
        <StagePicker
          context={p.props.context}
          stages={p.stages}
          titleFields={p.props.titleFields ?? []}
          selected={selectedStage}
          onSelect={setSelectedStage}
        />
      ) : null}
      {activeTasks ? (
        <>
          <TaskProgress context={p.props.context} tasks={activeTasks} statusField={str(p.props.statusField)} />
          <Collection operation={taskOp} rows={activeTasks} />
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
