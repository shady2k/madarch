import { useMemo, useState, type ReactElement, type ReactNode } from "react";
import { messages } from "@madarch/contract-i18n";
import type { UiPluginDirectoryProps, UiReactComponentProps } from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { SelectionControls, SelectionResults } from "./selection-controls.tsx";
import { allIds, visibleGroups } from "./selection-row.tsx";

const t = messages("ui.plugin-directory", { en, ru });

function selectionHandlers(
  input: UiPluginDirectoryProps,
  visibleIds: readonly string[],
  selected: readonly string[],
  selectedSet: ReadonlySet<string>,
) {
  return {
    selectVisible: () => {
      if (input.onSelectAll) {
        input.onSelectAll(visibleIds);
        return;
      }
      for (const id of visibleIds) if (!selectedSet.has(id)) input.onToggle?.(id);
    },
    selectGroup: (ids: readonly string[], select: boolean) => {
      if (input.onSelectGroup) {
        input.onSelectGroup(ids, select);
        return;
      }
      if (select) {
        if (input.onSelectAll) {
          input.onSelectAll(ids);
          return;
        }
        for (const id of ids) if (!selectedSet.has(id)) input.onToggle?.(id);
        return;
      }
      for (const id of ids) if (selectedSet.has(id)) input.onToggle?.(id);
    },
    clear: () => {
      if (input.onClearSelection) {
        input.onClearSelection();
        return;
      }
      for (const id of selected) input.onToggle?.(id);
    },
  };
}

export function SelectionDirectory({
  context,
  props: input,
}: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => input?.groups ?? [], [input?.groups]);
  if (!input?.groups) return null;
  const selected = input.selected ?? [];
  const selectedSet = new Set(selected);
  const all = allIds(groups);
  const shown = visibleGroups(groups, query.trim().toLowerCase());
  const handlers = selectionHandlers(input, allIds(shown), selected, selectedSet);
  const disabled = input.disabled === true;
  return (
    <div className="grid min-w-0 gap-3">
      {input.controls as ReactNode}
      <SelectionControls
        context={context}
        query={query}
        onQuery={setQuery}
        selectedCount={all.filter((id) => selectedSet.has(id)).length}
        totalCount={all.length}
        onSelectAll={handlers.selectVisible}
        onClear={handlers.clear}
        disabled={disabled}
      />
      <SelectionResults
        context={context}
        groups={shown}
        selectedSet={selectedSet}
        onToggle={input.onToggle}
        onSelectGroup={handlers.selectGroup}
        disabled={disabled}
        emptyMessage={input.emptyMessage ?? t("no-match")}
      />
    </div>
  );
}
