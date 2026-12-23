import { useEffect, useState, type ReactElement } from "react";
import type { JsonValue, UiCollectionViewProps, UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  buildRowFields,
  hasOperation,
  propString,
  propStringList,
  readDetailEntity,
  readPagedRows,
  readStagesForMilestone,
  useAsyncState,
  type Row,
} from "./work-data.ts";
import { Criteria, StagePicker, TaskProgress } from "./work-parts.tsx";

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
type WorkFields = Partial<Record<(typeof KEYS)[number] | "entityKind", string>>;
type WorkProps = WorkFields & { readonly context: UiComponentContext; readonly id: string; readonly titleFields?: readonly string[]; readonly revision?: number };
interface MilestoneState {
  readonly tasks?: readonly Row[] | null;
  readonly entity?: Row | null;
  readonly stages?: readonly Row[];
}
const str = (v: string | undefined) => v ?? "";

function useMilestoneData(p: WorkProps): MilestoneState {
  const key = `${p.id}:${str(p.entityKind)}:${str(p.taskOperation)}:${str(p.stageOperation)}:${str(p.parentRelation)}:${String(p.revision ?? "")}`;
  const empty = (): MilestoneState => ({ tasks: null, entity: null, stages: [] });
  return useAsyncState<MilestoneState>(
    p.context.signal,
    key,
    {},
    async (s) => {
      if (!hasOperation(p.context, str(p.taskOperation))) return empty();
      const [taskOp, rel] = [str(p.taskOperation), str(p.parentRelation)];
      const [tasks, entity, stages] = await Promise.all([
        readPagedRows(p.context, taskOp, rel ? { [rel]: p.id } : {}, s, p.taskEntityType || undefined),
        readDetailEntity(p.context, str(p.entityKind), p.id, s).catch(() => null),
        readStagesForMilestone(
          p.context,
          str(p.stageOperation),
          rel,
          p.id,
          str(p.orderField),
          p.titleFields ?? [],
          s,
        ).catch(() => []),
      ]);
      return { tasks, entity, stages };
    },
    empty,
  );
}

function useStageTasks(p: WorkProps, selectedStage: string) {
  const [taskOp, rel] = [str(p.taskOperation), str(p.parentRelation)];
  return useAsyncState<readonly Row[] | null | undefined>(
    p.context.signal,
    `${selectedStage}:${taskOp}:${rel}:${String(p.revision ?? "")}`,
    undefined,
    (s) =>
      selectedStage && hasOperation(p.context, taskOp)
        ? readPagedRows(p.context, taskOp, rel ? { [rel]: selectedStage } : {}, s, p.taskEntityType || undefined)
        : Promise.resolve(undefined),
    () => null,
  );
}

function TasksList(p: {
  readonly context: UiComponentContext;
  readonly taskOp: string;
  readonly statusField: string;
  readonly tasks: readonly Row[];
}): ReactElement {
  const CollectionView = p.context.component<UiCollectionViewProps>("ui.collection-view");
  const fields = buildRowFields(p.context, p.taskOp);
  const rows = p.tasks as readonly Readonly<Record<string, JsonValue>>[];
  const limit = rows.length || 50;
  const data = { format: "row-set" as const, version: "1.0.0" as const, rows, total: rows.length, offset: 0, limit, fields, source: { entityKind: "task", id: p.taskOp } };
  return (
    <>
      <TaskProgress context={p.context} tasks={p.tasks} statusField={p.statusField} />
      <CollectionView data={data} views={[]} fields={fields} state={{ search: "", offset: 0, limit, busy: false }} allowed={[]} onIntent={() => {}} />
    </>
  );
}

function WorkBody(p: {
  props: WorkProps;
  tasks: readonly Row[] | null | undefined;
  stages: readonly Row[] | undefined;
}): ReactElement {
  const [selectedStage, setSelectedStage] = useState("");
  useEffect(() => {
    setSelectedStage("");
  }, [p.props.id]);
  const taskOp = str(p.props.taskOperation);
  const stageTasks = useStageTasks(p.props, selectedStage);
  const activeTasks = selectedStage ? stageTasks : p.tasks;
  const loading = activeTasks === undefined && hasOperation(p.props.context, taskOp);
  return (
    <>
      {p.stages?.length ? (
        <StagePicker context={p.props.context} stages={p.stages} titleFields={p.props.titleFields ?? []} selected={selectedStage} onSelect={setSelectedStage} />
      ) : null}
      {activeTasks ? (
        <TasksList context={p.props.context} taskOp={taskOp} statusField={str(p.props.statusField)} tasks={activeTasks} />
      ) : (
        <p className="m-0 text-small text-muted">{loading ? t("loading") : t("tasks-unavailable")}</p>
      )}
    </>
  );
}

function parseWorkProps(context: UiComponentContext, raw: Readonly<Record<string, unknown>> | undefined): WorkProps | null {
  const card = context.objectCard;
  if (!card) return null;
  const fields = Object.fromEntries(KEYS.map((k) => [k, propString(raw, k)])) as WorkFields;
  return {
    context,
    id: card.id,
    entityKind: card.entityKind,
    titleFields: propStringList(raw, "titleFields"),
    ...fields,
    ...(card.revision !== undefined ? { revision: card.revision } : {}),
  };
}

export default function MilestoneWorkExtension({ context, props }: UiReactComponentProps): ReactElement | null {
  const wp = parseWorkProps(context, props ?? context.props);
  if (!wp) return null;
  const { tasks, entity, stages } = useMilestoneData(wp);
  const dueDate = entity?.[str(wp.dueDateField)];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Criteria context={context} criteria={entity?.[str(wp.criteriaField)]} criterion={entity?.[str(wp.criterionField)]} />
      {typeof dueDate === "string" && dueDate ? <p className="m-0 text-small text-secondary">{t("due-date", { date: dueDate })}</p> : null}
      <WorkBody props={wp} tasks={tasks} stages={stages} />
    </div>
  );
}
