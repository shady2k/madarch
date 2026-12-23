import { useMemo, useState, type ReactElement, type ReactNode } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiInputProps,
  UiPluginDirectoryProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { allIds, SelectionRow, visibleGroups } from "./selection-row.tsx";

const t = messages("ui.plugin-directory", { en, ru });
type Ctx = UiReactComponentProps["context"];

function SelectionControls({
  context,
  query,
  onQuery,
  selectedCount,
  totalCount,
  onSelectAll,
  onClear,
}: {
  readonly context: Ctx;
  readonly query: string;
  readonly onQuery: (value: string) => void;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="grid gap-2">
      <Input
        type="search"
        aria-label={t("search")}
        placeholder={t("search")}
        value={query}
        onChange={(event) => {
          onQuery(event.target.value);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={onSelectAll} disabled={totalCount === 0}>
          {t("select-all")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear} disabled={selectedCount === 0}>
          {t("clear-selection")}
        </Button>
        <p role="status" className="m-0 ml-auto text-small text-secondary">
          {t("selected-count", { selected: selectedCount, total: totalCount })}
        </p>
      </div>
    </div>
  );
}

export function SelectionDirectory({
  context,
  props,
}: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  const input = props;
  const [query, setQuery] = useState("");
  const groups = useMemo(() => input?.groups ?? [], [input?.groups]);
  const selected = input?.selected ?? [];
  if (!input?.groups) return null;
  const needle = query.trim().toLowerCase();
  const selectedSet = new Set(selected);
  const all = allIds(groups);
  const count = all.filter((id) => selectedSet.has(id)).length;
  const shown = visibleGroups(groups, needle);
  const visibleIds = allIds(shown);
  const Card = context.component("ui.card");
  const selectVisible = () => {
    if (input.onSelectAll) {
      input.onSelectAll(visibleIds);
      return;
    }
    for (const id of visibleIds) if (!selectedSet.has(id)) input.onToggle?.(id);
  };
  const clear = () => {
    if (input.onClearSelection) {
      input.onClearSelection();
      return;
    }
    for (const id of selected) input.onToggle?.(id);
  };
  return (
    <div className="grid min-w-0 gap-3">
      {input.controls as ReactNode}
      <SelectionControls
        context={context}
        query={query}
        onQuery={setQuery}
        selectedCount={count}
        totalCount={all.length}
        onSelectAll={selectVisible}
        onClear={clear}
      />
      {shown.length === 0 ? (
        <p role="status" className="m-0 text-small text-muted">
          {input.emptyMessage ?? t("no-match")}
        </p>
      ) : null}
      {shown.map((group) => (
        <Card
          key={group.id}
          {...(group.title ? { title: group.title } : {})}
          content={
            <ul className="m-0 list-none divide-y divide-line p-0">
              {group.items.map((item) => (
                <SelectionRow
                  key={item.id}
                  context={context}
                  item={item}
                  checked={selectedSet.has(item.id)}
                  onToggle={input.onToggle}
                />
              ))}
            </ul>
          }
        />
      ))}
    </div>
  );
}
