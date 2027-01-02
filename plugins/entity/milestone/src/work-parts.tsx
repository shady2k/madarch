import type { ReactElement } from "react";
import type {
  JsonValue,
  UiCollectionViewProps,
  UiComponentContext,
  UiCriteriaListProps,
  UiProgressSummaryProps,
  UiWorkCollectionProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { buildRowFields, type Row } from "./work-data.ts";

function readCriteria(criteria: JsonValue | undefined, criterion: JsonValue | undefined): string[] {
  if (Array.isArray(criteria)) {
    const list = criteria.filter((i): i is string => typeof i === "string" && i.trim().length > 0);
    if (list.length) return list;
  }
  return typeof criterion === "string"
    ? criterion
        .split(/\r?\n/)
        .map((line) =>
          line
            .trim()
            .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
            .trim(),
        )
        .filter(Boolean)
    : [];
}

export function Criteria(p: {
  readonly context: UiComponentContext;
  readonly criteria: JsonValue | undefined;
  readonly criterion: JsonValue | undefined;
}): ReactElement | null {
  const items = readCriteria(p.criteria, p.criterion);
  if (!items.length) return null;
  const Disclosure = p.context.component("ui.disclosure");
  if (p.context.hasReactComponent?.("ui.criteria-list") === true) {
    const CriteriaList = p.context.component<UiCriteriaListProps>("ui.criteria-list");
    return (
      <Disclosure label={`${t("criteria")} · ${String(items.length)}`}>
        <CriteriaList items={items} />
      </Disclosure>
    );
  }
  const Card = p.context.component("ui.card");
  return (
    <Disclosure label={`${t("criteria")} · ${String(items.length)}`}>
      <Card variant="reading" items={items.map((item, i) => ({ label: item, badge: String(i + 1) }))} />
    </Disclosure>
  );
}

function TaskProgress(p: {
  readonly context: UiComponentContext;
  readonly tasks: readonly Row[];
  readonly statusField: string;
}): ReactElement {
  const Progress = p.context.component<UiProgressSummaryProps>("ui.progress-summary");
  const done = p.tasks.filter((task) => task[p.statusField] === "done").length;
  const total = p.tasks.length;
  const summary = t("task-progress", { done, total });
  return (
    <div role="region" aria-label={t("work-tab")}>
      {total > 0 ? (
        <Progress title={summary} progress={{ value: done, max: total }} />
      ) : (
        <p className="m-0 text-small text-secondary">{summary}</p>
      )}
    </div>
  );
}

export function TasksList(p: {
  readonly context: UiComponentContext;
  readonly taskOp: string;
  readonly statusField: string;
  readonly tasks: readonly Row[];
}): ReactElement {
  const WorkCollection = p.context.component<UiWorkCollectionProps>("ui.work-collection");
  const fields = buildRowFields(p.context, p.taskOp);
  const rows = p.tasks;
  const limit = rows.length || 50;
  const collection: UiCollectionViewProps = {
    data: {
      format: "row-set",
      version: "1.0.0",
      rows,
      total: rows.length,
      offset: 0,
      limit,
      fields,
      source: { entityKind: "task", id: p.taskOp },
    },
    views: [],
    fields,
    state: { search: "", offset: 0, limit, busy: false },
    allowed: [],
    onIntent: () => {},
  };
  return (
    <>
      <TaskProgress context={p.context} tasks={p.tasks} statusField={p.statusField} />
      <WorkCollection collection={collection} />
    </>
  );
}
