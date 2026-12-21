import { t } from "./messages.ts";
import { type ReactElement } from "react";
import { record, text, type UiComponentContext } from "@madarch/contract-ui";

function asList(raw: unknown): readonly unknown[] {
  return Array.isArray(raw) ? (raw as readonly unknown[]) : [];
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function groupByRelation(items: readonly unknown[]): readonly (readonly [string, number])[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const type = nonEmpty(record(item)?.relationType);
    if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function EntityOverviewCard({
  context,
  entity,
  status,
  outgoing,
  incoming,
}: {
  readonly context: UiComponentContext;
  readonly entity: Readonly<Record<string, unknown>>;
  readonly status: string | undefined;
  readonly outgoing: unknown;
  readonly incoming: unknown;
}): ReactElement | null {
  const criterion = nonEmpty(entity.criterion);
  const targetDate = nonEmpty(entity.target_date);
  const outList = asList(outgoing);
  const inList = asList(incoming);
  const hasContent = Boolean(criterion || targetDate || outList.length || inList.length);
  if (!hasContent) return null;
  const Card = context.component("ui.card");
  const groups = groupByRelation([...outList, ...inList]);
  const badges = [
    t("incoming-count", { total: inList.length }),
    t("outgoing-count", { total: outList.length }),
    ...groups.map(([rel, count]) => `${rel}: ${String(count)}`),
  ];
  return (
    <Card
      title={t("overview")}
      badge={status}
      meta={targetDate ? t("due-date", { date: targetDate }) : undefined}
      description={criterion ? text(criterion) : undefined}
      badges={badges}
    />
  );
}
