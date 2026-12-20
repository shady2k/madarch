import { t } from "./messages.ts";
import { useState, type ReactElement } from "react";
import { record, text, type UiReactComponentProps } from "@madarch/contract-ui";
import { Button, Metadata, Paragraph, SectionTitle, Stack, cn } from "@madarch/ui-primitives";

interface MasterItem {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
  readonly detail?: string;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function itemOptional(row: Record<string, unknown>) {
  const summary = str(row.summary) ?? str(row.description);
  const detail = row.detail !== undefined ? text(row.detail) : summary;
  return { ...(summary ? { summary } : {}), ...(detail ? { detail } : {}) };
}

function parseItem(raw: unknown, idx: number): MasterItem | undefined {
  const row = record(raw);
  if (!row) return undefined;
  const title = str(row.title) ?? str(row.label) ?? str(row.id);
  if (!title) return undefined;
  return { id: str(row.id) ?? String(idx), title, ...itemOptional(row) };
}

function readItems(context: UiReactComponentProps["context"]): readonly MasterItem[] {
  const raw: unknown = context.props?.items ?? record(context.data)?.items ?? context.data;
  return Array.isArray(raw) ? raw.map(parseItem).filter((item): item is MasterItem => item !== undefined) : [];
}

function ItemButton({ item, isSelected, onSelect }: { item: MasterItem; isSelected: boolean; onSelect: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      aria-current={isSelected ? "true" : undefined}
      className={cn(
        "w-full flex-col items-start rounded-[var(--radius-row)] px-3 py-2",
        isSelected && "bg-[var(--surface-active)] font-semibold text-ink",
      )}
      onClick={onSelect}
    >
      <span>{item.title}</span>
      {item.summary ? <Metadata>{item.summary}</Metadata> : null}
    </Button>
  );
}

export default function MasterDetailComponent({ context }: UiReactComponentProps): ReactElement {
  const items = readItems(context);
  const [selectedId, setSelectedId] = useState(() => items[0]?.id ?? "");
  const active = items.find((item) => item.id === selectedId) ?? items[0];

  if (!items.length) return <Paragraph className="text-small text-muted">{t("no-items-available")}</Paragraph>;
  return (
    <div className="ui-master-detail grid grid-cols-1 gap-4 md:grid-cols-[minmax(14rem,1fr)_2fr]">
      <Stack gap={1} className="rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] p-2">
        {items.map((item) => (
          <ItemButton
            key={item.id}
            item={item}
            isSelected={item.id === active?.id}
            onSelect={() => {
              setSelectedId(item.id);
            }}
          />
        ))}
      </Stack>
      <section className="rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
        {active ? (
          <Stack gap={2}>
            <SectionTitle>{active.title}</SectionTitle>
            <Paragraph className="text-small text-secondary">{active.detail ?? "No details."}</Paragraph>
          </Stack>
        ) : null}
      </section>
    </div>
  );
}
