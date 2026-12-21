import { enumLabel } from "@madarch/contract-i18n";
import { useEffect, useState, type ReactElement } from "react";
import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";
import { objectTitle } from "./sections.tsx";
import { t } from "./messages.ts";

type Task = Record<string, unknown>;
const taskList = "task.list";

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

function Criteria({ context, value }: { context: UiComponentContext; value: unknown }): ReactElement | null {
  const Disclosure = context.component("ui.disclosure");
  const values: unknown[] = Array.isArray(value) ? value : [value];
  const criteria = values.filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
  if (!criteria.length) return null;
  return (
    <Disclosure label={t("criteria")}>
      <ul>
        {criteria.map((item, index) => (
          <li key={index} className="whitespace-pre-wrap">
            {item}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function TaskProgress({ context, tasks }: { context: UiComponentContext; tasks: Task[] }): ReactElement {
  const List = context.component("ui.definition-list");
  const operation = context.operations.find(({ name }) => name === taskList);
  const byStatus = new Map<string, number>();
  for (const task of tasks) {
    const status = typeof task.status === "string" ? task.status : "";
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
  }
  const done = byStatus.get("done") ?? 0;
  return (
    <section aria-label={t("work-tab")}>
      <p>{t("task-progress", { done, total: tasks.length })}</p>
      {tasks.length > 0 && (
        <List
          items={[...byStatus].map(([id, count]) => ({
            id,
            label: id ? enumLabel("task", operation?.collection?.locales, id) : t("no-status"),
            value: String(count),
          }))}
        />
      )}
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

export function MilestoneWork({
  context,
  id,
  criterion,
  date,
  revision,
}: {
  context: UiComponentContext;
  id: string;
  criterion: unknown;
  date: unknown;
  revision: number;
}): ReactElement {
  const tasks = useTasks(context, id, revision);
  const Collection = context.component("view.collection");
  const available = context.operations.some(({ name }) => name === taskList);
  return (
    <>
      <Criteria context={context} value={criterion} />
      {typeof date === "string" && date && <p>{t("due-date", { date })}</p>}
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

export function MilestoneTabs({
  context,
  tab,
  setTab,
  count,
}: {
  context: UiComponentContext;
  tab: string;
  setTab: (tab: string) => void;
  count: number;
}): ReactElement {
  const Tabs = context.component("ui.tabs");
  const items = [
    { id: "work", label: t("work-tab") },
    { id: "details", label: t("milestone-tab") },
    { id: "relations", label: t("relations-tab", { total: count }) },
  ];
  return <Tabs label={t("milestone-tabs")} activeId={tab} onSelect={setTab} items={items} />;
}

type Link = { href: string; title: string };
export type RelatedLinks = ReadonlyMap<string, Link>;
type CollectionOp = UiComponentContext["operations"][number];
type Lookup = { ids: Set<string>; links: Map<string, Link> };
async function scanCollection(context: UiComponentContext, op: CollectionOp, lookup: Lookup) {
  let offset = 0;
  while (lookup.ids.size) {
    const page = record(await context.invoke(op.name, { limit: 500, offset }, context.signal).catch(() => null));
    const rows = page?.items;
    if (!Array.isArray(rows) || !rows.length) return;
    collectLinks(rows, op, lookup);
    offset += rows.length;
    if (typeof page?.total !== "number" || offset >= page.total) return;
  }
}

function collectLinks(rows: unknown[], { collection, name }: CollectionOp, { ids, links }: Lookup) {
  if (!collection) return;
  for (const row of rows.map(record)) {
    if (typeof row?.id !== "string" || !ids.delete(row.id)) continue;
    links.set(row.id, {
      href: hashHref("collection", name, row.id),
      title: objectTitle(row, collection.detail?.titleField, collection.label),
    });
  }
}

export async function relatedLinks(context: UiComponentContext, ids: readonly string[]): Promise<RelatedLinks> {
  const lookup = { ids: new Set(ids), links: new Map<string, Link>() };
  for (const op of context.operations) {
    if (!lookup.ids.size || context.signal.aborted) break;
    if (op.collection?.detail && op.name.endsWith(".list")) await scanCollection(context, op, lookup);
  }
  return lookup.links;
}
