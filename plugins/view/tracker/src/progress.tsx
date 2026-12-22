import { enumLabel } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import type { Row } from "./data.ts";
import { t } from "./messages.ts";

const STATUS_ORDER = ["done", "in_review", "in_progress", "todo", "open", "backlog", "blocked", "cancelled"];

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

function readCriteria(criteria: unknown, criterion: unknown): string[] {
  if (Array.isArray(criteria)) {
    const list = criteria.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    if (list.length) return list;
  }
  return typeof criterion === "string" ? splitCriterionLines(criterion) : [];
}

export function Criteria(p: {
  context: UiComponentContext;
  criteria: unknown;
  criterion: unknown;
}): ReactElement | null {
  const Disclosure = p.context.component("ui.disclosure");
  const items = readCriteria(p.criteria, p.criterion);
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

export function TaskProgress({
  context,
  taskOperation,
  tasks,
}: {
  context: UiComponentContext;
  taskOperation: string;
  tasks: readonly Row[];
}): ReactElement {
  const Charts = context.component("ui.charts");
  const operation = context.operations.find(({ name }) => name === taskOperation);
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
