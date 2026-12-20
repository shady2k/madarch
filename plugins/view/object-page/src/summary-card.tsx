import type { ReactElement } from "react";
import { record, text } from "@madarch/contract-ui";
import { Badge, InlineGroup, Metadata, Paragraph, SectionTitle, Stack } from "@madarch/ui-primitives";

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
  entity,
  outgoing,
  incoming,
}: {
  readonly entity: Readonly<Record<string, unknown>>;
  readonly outgoing: unknown;
  readonly incoming: unknown;
}): ReactElement | null {
  const criterion = nonEmpty(entity.criterion);
  const targetDate = nonEmpty(entity.target_date);
  const status = nonEmpty(entity.status);
  const outList = asList(outgoing);
  const inList = asList(incoming);
  if (!criterion && !targetDate && outList.length === 0 && inList.length === 0) return null;
  const groups = groupByRelation([...outList, ...inList]);
  return (
    <section className="record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <Stack gap={2}>
        <InlineGroup gap={2} className="items-center">
          <SectionTitle>Обзор</SectionTitle>
          {status ? <Badge>{status}</Badge> : null}
          {targetDate ? <Metadata>{`Срок: ${targetDate}`}</Metadata> : null}
        </InlineGroup>
        {criterion ? <Paragraph className="text-small text-ink">{text(criterion)}</Paragraph> : null}
        <InlineGroup gap={2}>
          <Badge>{`Входящие: ${String(inList.length)}`}</Badge>
          <Badge>{`Исходящие: ${String(outList.length)}`}</Badge>
          {groups.map(([rel, count]) => (
            <Badge key={rel}>{`${rel}: ${String(count)}`}</Badge>
          ))}
        </InlineGroup>
      </Stack>
    </section>
  );
}
