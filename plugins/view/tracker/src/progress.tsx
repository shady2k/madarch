import { enumLabel } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { fieldValue, type Row } from "./data.ts";
import { t } from "./messages.ts";

const STATUS_ORDER = ["done", "in_review", "in_progress", "todo", "open", "backlog", "blocked", "cancelled"];
const splitLines = (raw: string) =>
  raw
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
        .trim(),
    )
    .filter(Boolean);

function readCriteria(criteria: unknown, criterion: unknown): string[] {
  if (Array.isArray(criteria)) {
    const list = criteria.filter((i): i is string => typeof i === "string" && i.trim().length > 0);
    if (list.length) return list;
  }
  return typeof criterion === "string" ? splitLines(criterion) : [];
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
        {items.map((item, i) => (
          <li key={i} className="flex items-baseline gap-2 whitespace-pre-wrap text-small text-ink">
            <span className="shrink-0 font-mono text-meta tabular-nums text-muted">{String(i + 1)}.</span>
            <span className="min-w-0 flex-1">{item}</span>
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}

const rankStatus = (k: string) => {
  const idx = STATUS_ORDER.indexOf(k);
  return idx === -1 ? STATUS_ORDER.length : idx;
};

export function TaskProgress(p: {
  context: UiComponentContext;
  taskOperation: string;
  tasks: readonly Row[];
  statusField: string;
  enumPrefix: string;
}): ReactElement {
  const Charts = p.context.component("ui.charts");
  const locales = p.context.operations.find(({ name }) => name === p.taskOperation)?.collection?.locales;
  const byStatus = new Map<string, number>();
  for (const task of p.tasks) {
    const raw = fieldValue(task, p.statusField);
    const status = typeof raw === "string" ? raw : "";
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
  }
  const summary = t("task-progress", { done: byStatus.get("done") ?? 0, total: p.tasks.length });
  const rows = [...byStatus.entries()]
    .sort(([a], [b]) => rankStatus(a) - rankStatus(b))
    .map(([id, count]) => ({
      label: `${id ? enumLabel(p.enumPrefix, locales, id) : t("no-status")} · ${String(count)}`,
      value: count,
    }));
  const fallback = () => <p className="m-0 text-small text-secondary">{summary}</p>;
  return (
    <section aria-label={t("work-tab")}>
      {rows.length ? <Charts kind="stacked" title={summary} rows={rows} fallback={fallback} /> : fallback()}
    </section>
  );
}
