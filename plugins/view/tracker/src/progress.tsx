import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { fieldValue, rowLabel, type Row } from "./data.ts";
import { t } from "./messages.ts";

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
  const Card = p.context.component("ui.card");
  const items = readCriteria(p.criteria, p.criterion);
  if (!items.length) return null;
  return (
    <Disclosure label={`${t("criteria")} · ${String(items.length)}`}>
      <Card variant="reading" items={items.map((item, i) => ({ label: item, badge: String(i + 1) }))} />
    </Disclosure>
  );
}

export function StagePicker(p: {
  context: UiComponentContext;
  stages: readonly Row[];
  titleFields: readonly string[];
  selected: string;
  onSelect: (id: string) => void;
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

export function TaskProgress(p: {
  context: UiComponentContext;
  tasks: readonly Row[];
  statusField: string;
}): ReactElement {
  const Charts = p.context.component("ui.charts");
  const done = p.tasks.filter((task) => fieldValue(task, p.statusField) === "done").length;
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
