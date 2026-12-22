import { enumLabel } from "@madarch/contract-i18n";
import { useEffect, useState, type ReactElement } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Task = Record<string, unknown>;
const taskList = "task.list";
const STATUS_ORDER = ["done", "in_review", "in_progress", "todo", "open", "backlog", "blocked", "cancelled"];

async function readMilestoneTasks(context: UiComponentContext, id: string): Promise<Task[]> {
  const tasks: Task[] = [];
  let offset = 0;
  for (;;) {
    const { items, total } = await taskPage(context, id, offset);
    for (const item of items) {
      const row = record(item);
      if (row?.entityType === "task") tasks.push(row);
    }
    offset += items.length;
    if (offset >= total) return tasks;
    if (!items.length) throw new Error(t("tasks-unavailable"));
  }
}

async function taskPage(context: UiComponentContext, id: string, offset: number) {
  const result = record(await context.invoke(taskList, { partOf: id, offset, limit: 500 }, context.signal));
  if (!Array.isArray(result?.items) || typeof result.total !== "number") throw new Error(t("tasks-unavailable"));
  return { items: result.items as unknown[], total: result.total };
}

function splitCriterionLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
        .trim(),
    )
    .filter(Boolean);
}

function readCriteriaList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function extractLegacyCriterion(value: unknown): string[] {
  return typeof value === "string" ? splitCriterionLines(value) : [];
}

function Criteria(p: { context: UiComponentContext; criteria: unknown; criterion: unknown }): ReactElement | null {
  const Disclosure = p.context.component("ui.disclosure");
  const primary = readCriteriaList(p.criteria);
  const items = primary.length ? primary : extractLegacyCriterion(p.criterion);
  if (!items.length) return null;
  return (
    <Disclosure label={`${t("criteria")} · ${String(items.length)}`}>
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {items.map((item, index) => (
          <li key={index} className="flex items-baseline gap-2 whitespace-pre-wrap text-small text-ink">
            <span className="shrink-0 font-mono text-meta tabular-nums text-muted">{String(index + 1)}.</span>
            <span className="min-w-0 flex-1">{item}</span>
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}

function orderedStatuses(byStatus: ReadonlyMap<string, number>): readonly [string, number][] {
  const rank = (key: string): number => {
    const idx = STATUS_ORDER.indexOf(key);
    return idx === -1 ? STATUS_ORDER.length : idx;
  };
  return [...byStatus.entries()].sort(([a], [b]) => rank(a) - rank(b));
}

function TaskProgress({ context, tasks }: { context: UiComponentContext; tasks: Task[] }): ReactElement {
  const Charts = context.component("ui.charts");
  const operation = context.operations.find(({ name }) => name === taskList);
  const byStatus = new Map<string, number>();
  for (const task of tasks) {
    const status = typeof task.status === "string" ? task.status : "";
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
  }
  const done = byStatus.get("done") ?? 0;
  const summary = t("task-progress", { done, total: tasks.length });
  const rows = orderedStatuses(byStatus).map(([id, count]) => ({
    label: `${id ? enumLabel("task", operation?.collection?.locales, id) : t("no-status")} · ${String(count)}`,
    value: count,
  }));
  const fallback = () => <p className="m-0 text-small text-secondary">{summary}</p>;
  return (
    <section aria-label={t("work-tab")}>
      {rows.length > 0 ? <Charts kind="stacked" title={summary} rows={rows} fallback={fallback} /> : fallback()}
    </section>
  );
}

function useTasks(context: UiComponentContext, id: string, revision: number) {
  const [tasks, setTasks] = useState<Task[] | null>();
  useEffect(() => {
    let active = true;
    if (!context.operations.some(({ name }) => name === taskList)) return;
    void readMilestoneTasks(context, id).then(
      (rows) => {
        if (active) setTasks(rows);
      },
      () => {
        if (active) setTasks(null);
      },
    );
    return () => {
      active = false;
    };
  }, [context.operations, context.invoke, context.signal, context, id, revision]);
  return tasks;
}

interface MilestoneWorkProps {
  context: UiComponentContext;
  id: string;
  criteria: unknown;
  criterion: unknown;
  date: unknown;
  revision: number;
}

export function MilestoneWork({ context, id, criteria, criterion, date, revision }: MilestoneWorkProps): ReactElement {
  const tasks = useTasks(context, id, revision);
  const Collection = context.component("view.collection");
  const available = context.operations.some(({ name }) => name === taskList);
  return (
    <>
      <Criteria context={context} criteria={criteria} criterion={criterion} />
      {typeof date === "string" && date && <p className="m-0 text-small text-secondary">{t("due-date", { date })}</p>}
      {tasks ? (
        <>
          <TaskProgress context={context} tasks={tasks} />
          <Collection operation={taskList} rows={tasks} />
        </>
      ) : (
        <p>{tasks === undefined && available ? t("loading") : t("tasks-unavailable")}</p>
      )}
    </>
  );
}

export function MilestoneTabs(p: {
  context: UiComponentContext;
  tab: string;
  setTab: (tab: string) => void;
  count: number;
}): ReactElement {
  const Tabs = p.context.component("ui.tabs");
  const items = [
    { id: "work", label: t("work-tab") },
    { id: "details", label: t("milestone-tab") },
    { id: "relations", label: t("relations-tab", { total: p.count }) },
  ];
  return <Tabs label={t("milestone-tabs")} activeId={p.tab} onSelect={p.setTab} items={items} />;
}
