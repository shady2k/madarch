import { t } from "./messages.ts";
import { useState, type ReactElement } from "react";
import {
  cn,
  record,
  text,
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

interface MasterItem {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
  readonly detail?: string;
}

function stringField(row: object, key: "id" | "title" | "label" | "summary" | "description"): string | undefined {
  const value = record(row)?.[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function itemOptional(row: object) {
  const summary = stringField(row, "summary") ?? stringField(row, "description");
  const rawDetail = record(row)?.detail;
  const detail =
    rawDetail === undefined
      ? summary
      : rawDetail === null || typeof rawDetail === "string"
        ? text(rawDetail)
        : JSON.stringify(rawDetail, undefined, 2);
  return { ...(summary ? { summary } : {}), ...(detail ? { detail } : {}) };
}

function parseItem(raw: object, idx: number): MasterItem | undefined {
  const row = record(raw);
  if (!row) return undefined;
  const id = stringField(row, "id");
  const title = stringField(row, "title") ?? stringField(row, "label") ?? id;
  return title ? { id: id ?? String(idx), title, ...itemOptional(row) } : undefined;
}

function readItems(context: UiReactComponentProps["context"]): readonly MasterItem[] {
  const raw = context.props?.items ?? record(context.data)?.items ?? context.data;
  return Array.isArray(raw) ? raw.map(parseItem).filter((item): item is MasterItem => item !== undefined) : [];
}

function ItemButton({
  context,
  item,
  isSelected,
  onSelect,
}: {
  readonly context: UiComponentContext;
  readonly item: MasterItem;
  readonly isSelected: boolean;
  readonly onSelect: () => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      {...(isSelected ? { "aria-current": "true" as const } : {})}
      data-state={isSelected ? "selected" : "idle"}
      className={cn(
        "w-full flex-col items-start rounded-[var(--radius-row)] px-3 py-2",
        isSelected && "bg-[var(--surface-active)] font-semibold text-ink",
      )}
      onClick={onSelect}
    >
      <span>{item.title}</span>
      {item.summary ? <span className="text-meta text-muted">{item.summary}</span> : null}
    </Button>
  );
}

export default function MasterDetailComponent({ context }: UiReactComponentProps): ReactElement {
  const items = readItems(context);
  const [selectedId, setSelectedId] = useState(() => items[0]?.id ?? "");
  const active = items.find((item) => item.id === selectedId) ?? items[0];

  if (!items.length) return <p className="m-0 text-small text-muted">{t("no-items-available")}</p>;
  return (
    <div className="ui-master-detail grid grid-cols-1 gap-4 md:grid-cols-[minmax(14rem,1fr)_2fr]">
      <div className="flex flex-col gap-1 rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] p-2">
        {items.map((item) => (
          <ItemButton
            key={item.id}
            context={context}
            item={item}
            isSelected={item.id === active?.id}
            onSelect={() => {
              setSelectedId(item.id);
            }}
          />
        ))}
      </div>
      <section className="rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
        {active ? (
          <div className="flex flex-col gap-2">
            <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-sans)]">
              {active.title}
            </h2>
            <p className="m-0 text-small text-secondary">{active.detail ?? t("no-details")}</p>
          </div>
        ) : null}
      </section>
    </div>
  );
}
