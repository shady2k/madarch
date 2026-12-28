import { useState, type ReactElement } from "react";
import {
  cn,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
  type UiStageItem,
  type UiStageItemProps,
  type UiStageListProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function matches(item: UiStageItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return item.label.toLowerCase().includes(needle) || (item.meta?.toLowerCase().includes(needle) ?? false);
}

function StageRow({
  context,
  item,
  selected,
  onSelect,
}: {
  readonly context: UiComponentContext;
  readonly item: UiStageItem;
  readonly selected: string;
  readonly onSelect: (id: string) => void;
}): ReactElement {
  const StageItem = context.component<UiStageItemProps>("ui.stage-item");
  const id = item.id ?? "";
  return (
    <StageItem
      item={{ ...item, active: selected === id }}
      onSelect={(next) => {
        onSelect(next === selected && id !== "" ? "" : next);
      }}
    />
  );
}

function StageFilter({
  context,
  value,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Input
      type="search"
      value={value}
      placeholder={t("filter")}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    />
  );
}

function StageGroup({
  context,
  shown,
  label,
  selected,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly shown: readonly UiStageItem[];
  readonly label: string;
  readonly selected: string;
  readonly raw: UiStageListProps;
}): ReactElement {
  if (!shown.length) return <p className="m-0 text-small text-muted">{t("no-matches")}</p>;
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {shown.map((item, index) => (
        <StageRow
          key={item.id ?? String(index)}
          context={context}
          item={item}
          selected={selected}
          onSelect={(id) => {
            raw.onSelect?.(id);
          }}
        />
      ))}
    </div>
  );
}

function StageBody({
  context,
  raw,
  shown,
  query,
  setQuery,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiStageListProps;
  readonly shown: readonly UiStageItem[];
  readonly query: string;
  readonly setQuery: (value: string) => void;
}): ReactElement {
  const filtered = raw.filterLabel !== undefined || raw.items.length > 6;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {filtered ? <StageFilter context={context} value={query} onChange={setQuery} /> : null}
      <StageGroup context={context} shown={shown} label={raw.label} selected={raw.selected ?? ""} raw={raw} />
    </div>
  );
}

export default function StageListPlugin({
  context,
  props,
}: UiReactComponentProps<UiStageListProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiStageListProps;
  const [query, setQuery] = useState("");
  const shown = raw.items.filter((item) => matches(item, query));
  if (!raw.items.length) return null;
  const body = <StageBody context={context} raw={raw} shown={shown} query={query} setQuery={setQuery} />;
  const Disclosure = context.component("ui.disclosure");
  return (
    <section
      data-testid={raw.testId ?? "stage-list"}
      className={cn("ui-stage-list min-w-0", raw.className)}
      aria-label={raw.label}
    >
      {raw.collapsible ? (
        <Disclosure label={raw.label} defaultOpen>
          {body}
        </Disclosure>
      ) : (
        body
      )}
    </section>
  );
}
