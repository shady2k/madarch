import type { ReactElement } from "react";
import type {
  JsonValue,
  UiButtonProps,
  UiCollectionViewProps,
  UiComponentContext,
  UiCriteriaListProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { buildRowFields, rowLabel, type Row } from "./work-data.ts";

function readCriteria(criteria: unknown, criterion: unknown): string[] {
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
  readonly criteria: unknown;
  readonly criterion: unknown;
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

export function StagePicker(p: {
  readonly context: UiComponentContext;
  readonly stages: readonly Row[];
  readonly titleFields: readonly string[];
  readonly selected: string;
  readonly onSelect: (id: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const items = [
    { id: "", label: t("all-tasks") },
    ...p.stages.flatMap((st) =>
      typeof st.id === "string" && st.id ? [{ id: st.id, label: rowLabel(st, p.titleFields) }] : [],
    ),
  ];
  return (
    <div role="group" aria-label={t("stages")} className="flex flex-wrap gap-2">
      {items.map((item) => {
        const active = p.selected === item.id;
        return (
          <Button
            key={item.id || "__all"}
            type="button"
            variant={active ? "default" : "outline"}
            size="sm"
            aria-pressed={active}
            onClick={() => {
              p.onSelect(item.id && active ? "" : item.id);
            }}
          >
            {item.label}
          </Button>
        );
      })}
    </div>
  );
}

function TaskProgress(p: {
  readonly context: UiComponentContext;
  readonly tasks: readonly Row[];
  readonly statusField: string;
}): ReactElement {
  const Charts = p.context.component("ui.charts");
  const done = p.tasks.filter((task) => task[p.statusField] === "done").length;
  const total = p.tasks.length;
  const summary = t("task-progress", { done, total });
  const fallback = () => <p className="m-0 text-small text-secondary">{summary}</p>;
  return (
    <div role="region" aria-label={t("work-tab")}>
      {total > 0 ? (
        <Charts kind="progress" max={total} rows={[{ label: summary, value: done }]} fallback={fallback} />
      ) : (
        fallback()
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
  const CollectionView = p.context.component<UiCollectionViewProps>("ui.collection-view");
  const fields = buildRowFields(p.context, p.taskOp);
  const rows = p.tasks as readonly Readonly<Record<string, JsonValue>>[];
  const limit = rows.length || 50;
  const data = {
    format: "row-set" as const,
    version: "1.0.0" as const,
    rows,
    total: rows.length,
    offset: 0,
    limit,
    fields,
    source: { entityKind: "task", id: p.taskOp },
  };
  return (
    <>
      <TaskProgress context={p.context} tasks={p.tasks} statusField={p.statusField} />
      <CollectionView
        data={data}
        views={[]}
        fields={fields}
        state={{ search: "", offset: 0, limit, busy: false }}
        allowed={[]}
        onIntent={() => {}}
      />
    </>
  );
}
