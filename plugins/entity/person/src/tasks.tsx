import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  type JsonValue,
  type RowFieldMeta,
  type UiAlertProps,
  type UiPageLoadingProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiObjectCardContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Row = Record<string, unknown>;
type State =
  | { readonly status: "loading" | "unlinked" | "error" }
  | { readonly status: "ready"; readonly tasks: readonly Row[] };

async function readTasks(ctx: UiComponentContext, assignee: string, signal: AbortSignal): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; ; ) {
    const res = record(
      await ctx.invoke(
        "graph.search",
        { type: "task", filter: { op: "eq", field: "assignee", value: assignee }, offset, limit: 100 },
        signal,
      ),
    );
    if (!Array.isArray(res?.items) || typeof res.total !== "number") throw new Error(t("tasks-unavailable"));
    rows.push(
      ...res.items
        .map((x) => record(x))
        .filter((x): x is Row => Boolean(x && (x.entityType === "task" || x.type === "task"))),
    );
    offset += res.items.length;
    if (offset >= res.total) return rows;
    if (!res.items.length) throw new Error(t("tasks-unavailable"));
  }
}

async function loadPersonTasks(
  ctx: UiComponentContext,
  card: UiObjectCardContext,
  signal: AbortSignal,
): Promise<State> {
  if (!ctx.operations.some((o) => o.name === "graph.search")) return { status: "error" };
  const shown = record(await ctx.invoke("graph.show", { id: card.id }, signal));
  const detail = record(shown?.fields) ?? shown;
  const rawKey = detail?.assignmentKey;
  const key = typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : undefined;
  if (!key) return { status: "unlinked" };
  return { status: "ready", tasks: await readTasks(ctx, key, signal) };
}

function usePersonTasks(ctx: UiComponentContext, card: UiObjectCardContext): State {
  const [state, setState] = useState<State>({ status: "loading" });
  const key = `${card.id}:${String(card.revision ?? "")}`;
  useEffect(() => {
    const ctrl = new AbortController();
    const abort = () => {
      ctrl.abort();
    };
    ctx.signal.addEventListener("abort", abort, { once: true });
    void loadPersonTasks(ctx, card, ctrl.signal).then(
      (next) => {
        if (!ctrl.signal.aborted) setState(next);
      },
      () => {
        if (!ctrl.signal.aborted) setState({ status: "error" });
      },
    );
    return () => {
      ctrl.abort();
      ctx.signal.removeEventListener("abort", abort);
    };
  }, [ctx, key]);
  return state;
}

function TaskProgress(p: { readonly context: UiComponentContext; readonly tasks: readonly Row[] }): ReactElement {
  const Charts = p.context.component("ui.charts");
  const done = p.tasks.filter((task) => task.status === "done").length;
  const total = p.tasks.length;
  const summary = t("task-progress", { done, total });
  const fallback = () => <p className="m-0 text-small text-secondary">{summary}</p>;
  return (
    <div role="region" aria-label={t("my-tasks-block")}>
      {total > 0 ? (
        <Charts kind="progress" max={total} rows={[{ label: summary, value: done }]} fallback={fallback} />
      ) : (
        fallback()
      )}
    </div>
  );
}

function ReadyTasks(p: { readonly context: UiComponentContext; readonly tasks: readonly Row[] }): ReactElement {
  if (!p.tasks.length) return <p className="m-0 text-small text-muted">{t("no-tasks")}</p>;
  const cols = p.context.operations.find((o) => o.entityType === "task")?.collection?.columns ?? ["title", "status"];
  const fields: readonly RowFieldMeta[] = cols.map((key) => ({ key, label: key, format: "text", sortable: true }));
  const rows = p.tasks as readonly Readonly<Record<string, JsonValue>>[];
  const CollectionView = p.context.component<UiCollectionViewProps>("ui.collection-view");
  const limit = rows.length || 50;
  return (
    <>
      <TaskProgress context={p.context} tasks={p.tasks} />
      <CollectionView
        data={{
          format: "row-set",
          version: "1.0.0",
          rows,
          total: rows.length,
          offset: 0,
          limit,
          fields,
          source: { entityKind: "task", id: "task.list" },
        }}
        views={[]}
        fields={fields}
        state={{ search: "", offset: 0, limit, busy: false }}
        allowed={[]}
        onIntent={() => {}}
      />
    </>
  );
}

function TasksBody(p: { readonly context: UiComponentContext; readonly state: State }): ReactElement {
  if (p.state.status === "loading") {
    const PageLoading = p.context.component<UiPageLoadingProps>("ui.page-loading");
    return <PageLoading label={t("loading")} variant="strip" />;
  }
  if (p.state.status === "unlinked") return <p className="m-0 text-small text-secondary">{t("assignee-unlinked")}</p>;
  if (p.state.status === "ready") return <ReadyTasks context={p.context} tasks={p.state.tasks} />;
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  return <Alert variant="problem">{t("tasks-unavailable")}</Alert>;
}

export default function PersonTasksBlock({ context }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  if (!card) return null;
  const Card = context.component("ui.card");
  return (
    <Card
      variant="reading"
      title={t("my-tasks-block")}
      content={<TasksBody context={context} state={usePersonTasks(context, card)} />}
    />
  );
}
