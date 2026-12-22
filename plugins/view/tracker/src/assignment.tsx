import type { ReactElement } from "react";
import type {
  UiAlertProps,
  UiComponentContext,
  UiObjectCardContext,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import {
  fieldValue,
  hasOperation,
  propString,
  readPagedRows,
  readRecordDetail,
  useAsyncState,
  type LoadedDetail,
  type Row,
} from "./data.ts";
import { t } from "./messages.ts";
import { TaskProgress } from "./progress.tsx";

type PersonTasksState =
  | { readonly status: "loading" | "unlinked" | "error" }
  | { readonly status: "ready"; readonly tasks: readonly Row[] };
type AssignmentConfig = Readonly<
  Record<"taskOperation" | "taskEntityType" | "statusField" | "assigneeFilterField" | "assignmentKeyField", string>
>;

const confirmedAssigneeKey = (detail: LoadedDetail | null, keyField: string): string | undefined => {
  const raw = fieldValue(detail?.response, keyField);
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
};

async function loadPersonTasks(
  context: UiComponentContext,
  card: UiObjectCardContext,
  c: AssignmentConfig,
  signal: AbortSignal,
): Promise<PersonTasksState> {
  const detail = await readRecordDetail(context, card.entityKind, card.id, signal);
  const key = confirmedAssigneeKey(detail, c.assignmentKeyField);
  if (!key || !c.assigneeFilterField) return { status: "unlinked" };
  const tasks = await readPagedRows(
    context,
    c.taskOperation,
    { [c.assigneeFilterField]: key },
    signal,
    c.taskEntityType || undefined,
  );
  return { status: "ready", tasks };
}

function usePersonTasks(ctx: UiComponentContext, card: UiObjectCardContext, c: AssignmentConfig): PersonTasksState {
  const key = `${card.entityKind}:${card.id}:${String(card.revision ?? "")}:${c.taskOperation}:${c.assigneeFilterField}:${c.assignmentKeyField}`;
  return useAsyncState<PersonTasksState>(
    ctx.signal,
    key,
    { status: "loading" },
    (signal) =>
      hasOperation(ctx, c.taskOperation) ? loadPersonTasks(ctx, card, c, signal) : Promise.resolve({ status: "error" }),
    () => ({ status: "error" }),
  );
}

function TasksBody({
  context,
  config,
  state,
}: {
  context: UiComponentContext;
  config: AssignmentConfig;
  state: PersonTasksState;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Collection = context.component("view.collection");
  if (state.status === "loading") return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  if (state.status === "unlinked") return <p className="m-0 text-small text-secondary">{t("assignee-unlinked")}</p>;
  if (state.status !== "ready") return <Alert variant="problem">{t("tasks-unavailable")}</Alert>;
  if (!state.tasks.length) return <p className="m-0 text-small text-muted">{t("no-tasks")}</p>;
  return (
    <>
      <TaskProgress
        context={context}
        taskOperation={config.taskOperation}
        tasks={state.tasks}
        statusField={config.statusField}
        enumPrefix={config.taskEntityType}
      />
      <Collection operation={config.taskOperation} rows={state.tasks} />
    </>
  );
}

export default function PersonTasksBlock({ context, props }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  if (!card) return null;
  const m = props ?? context.props;
  const p = (k: string) => propString(m, k);
  const config: AssignmentConfig = {
    taskOperation: p("taskOperation"),
    taskEntityType: p("taskEntityType"),
    statusField: p("statusField"),
    assigneeFilterField: p("assigneeFilterField"),
    assignmentKeyField: p("assignmentKeyField"),
  };
  return (
    <section aria-label={t("my-tasks-block")} className="flex min-w-0 flex-col gap-3">
      <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
        {t("my-tasks-block")}
      </h2>
      <TasksBody context={context} config={config} state={usePersonTasks(context, card, config)} />
    </section>
  );
}
