import type { ReactElement } from "react";
import {
  objectHrefForOperation,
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
  context: UiComponentContext;
  milestones: readonly Row[];
  op: string | undefined;
  titles: readonly string[];
}): ReactElement | null {
  if (!p.op || !p.milestones.length) return null;
  const Card = p.context.component("ui.card");
  const op = p.op;
  const items = p.milestones
    .filter((row): row is Row & { id: string } => typeof row.id === "string" && row.id.length > 0)
    .flatMap((row) => {
      const href = objectHrefForOperation(p.context.operations, op, row.id);
      return href ? [{ label: rowLabel(row, p.titles), href }] : [];
    });
  return items.length ? <Card title={t("milestones")} variant="reading" items={items} /> : null;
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
      <MilestoneLinks context={context} milestones={milestones} op={ms.op} titles={ms.titles} />
      {error ? (
        <Alert variant="problem">{error}</Alert>
      ) : tasks ? (
        <>
          <TaskProgress context={context} tasks={tasks} statusField={statusField} />
          <Collection operation={taskOp} rows={tasks} />
        </>
      ) : (
        <p className="m-0 text-small text-muted">{t("loading")}</p>
      )}
    </div>
  );
}
