import { useEffect, useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiComponentContext,
  UiObjectCardContext,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import { hasOperation, propString, readPagedRows, readRecordDetail, type Row } from "./data.ts";
import { t } from "./messages.ts";
import { TaskProgress } from "./progress.tsx";

type PersonTasksState =
  | { readonly status: "loading" }
  | { readonly status: "unlinked" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly tasks: readonly Row[] };

function canonicalAssigneeKey(entity: Row | undefined): string | undefined {
  const raw = entity?.identity;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function usePersonTasks(
  context: UiComponentContext,
  card: UiObjectCardContext,
  taskOperation: string,
): PersonTasksState {
  const [state, setState] = useState<PersonTasksState>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const onAbort = () => {
      controller.abort();
    };
    context.signal.addEventListener("abort", onAbort, { once: true });
    if (!hasOperation(context, taskOperation)) {
      setState({ status: "error" });
      return () => {
        context.signal.removeEventListener("abort", onAbort);
      };
    }
    void readRecordDetail(context, card.entityKind, card.id, controller.signal)
      .then(async (detail) => {
        const key = canonicalAssigneeKey(detail?.entity);
        if (!key) return { status: "unlinked" as const };
        const tasks = await readPagedRows(context, taskOperation, { assignee: key }, controller.signal, "task");
        return { status: "ready" as const, tasks };
      })
      .then(
        (next) => {
          if (!controller.signal.aborted) setState(next);
        },
        () => {
          if (!controller.signal.aborted) setState({ status: "error" });
        },
      );
    return () => {
      controller.abort();
      context.signal.removeEventListener("abort", onAbort);
    };
  }, [context, card.entityKind, card.id, card.revision, taskOperation]);
  return state;
}

function TasksBody({
  context,
  taskOperation,
  state,
}: {
  context: UiComponentContext;
  taskOperation: string;
  state: PersonTasksState;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Collection = context.component("view.collection");
  if (state.status === "loading") return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  if (state.status === "unlinked") return <p className="m-0 text-small text-secondary">{t("assignee-unlinked")}</p>;
  if (state.status === "error") return <Alert variant="problem">{t("tasks-unavailable")}</Alert>;
  if (!state.tasks.length) return <p className="m-0 text-small text-muted">{t("no-tasks")}</p>;
  return (
    <>
      <TaskProgress context={context} taskOperation={taskOperation} tasks={state.tasks} />
      <Collection operation={taskOperation} rows={state.tasks} />
    </>
  );
}

export default function PersonTasksBlock({ context, props }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  if (!card) return null;
  const taskOperation = propString(props ?? context.props, "taskOperation", "task.list");
  const state = usePersonTasks(context, card, taskOperation);
  return (
    <section aria-label={t("my-tasks-block")} className="flex min-w-0 flex-col gap-3">
      <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
        {t("my-tasks-block")}
      </h2>
      <TasksBody context={context} taskOperation={taskOperation} state={state} />
    </section>
  );
}
