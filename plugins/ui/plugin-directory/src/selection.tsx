import { useMemo, useState, type ReactElement, type ReactNode } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiChoiceMenuProps,
  UiPluginDirectoryProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { SelectionControls, SelectionResults } from "./selection-controls.tsx";
import { allIds, visibleGroups } from "./selection-row.tsx";

const t = messages("ui.plugin-directory", { en, ru });

function selectionHandlers(
  input: UiPluginDirectoryProps,
  visibleIds: readonly string[],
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
    clear: () => {
      if (input.onClearSelection) {
        input.onClearSelection(visibleIds);
        return;
      }
      for (const id of visibleIds) if (selectedSet.has(id)) input.onToggle?.(id);
    },
  };
}

type Area = { value: string; label: string; count: number };

function AreaFilter({
  context,
  areas,
  activeArea,
  onChange,
}: {
  context: UiReactComponentProps["context"];
  areas: readonly Area[];
  activeArea: string;
  onChange: (value: string) => void;
}) {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <div className="lg:hidden">
        <Choice label={t("areas")} value={activeArea} options={areas} onChange={onChange} className="w-auto" />
      </div>
      <div className="hidden max-h-60 content-start gap-1 overflow-y-auto lg:grid" role="group" aria-label={t("areas")}>
        {areas.map(({ value, label, count }) => (
          <Button
            key={value}
            variant="ghost"
            aria-pressed={value === activeArea}
            className="justify-between! whitespace-normal text-left aria-pressed:bg-[var(--surface-hover)]"
            onClick={() => {
              onChange(value);
            }}
          >
            <span>{label}</span>
            <span className="tabular-nums text-muted">{count}</span>
          </Button>
        ))}
      </div>
    </>
  );
}

function useSelection(input: UiPluginDirectoryProps | undefined) {
  const [query, setQuery] = useState("");
  const [area, setArea] = useState("");
  const groups = useMemo(() => input?.groups ?? [], [input?.groups]);
  const selectedSet = new Set(input?.selected ?? []);
  const all = allIds(groups);
  const shown = visibleGroups(groups, query.trim().toLowerCase());
  const activeArea = groups.some((group) => group.id === area) ? area : "";
  const results = activeArea ? shown.filter((group) => group.id === activeArea) : shown;
  const areas = [
    { value: "", label: t("all-areas"), count: all.length },
    ...groups.map((group) => ({ value: group.id, label: group.title ?? group.id, count: group.items.length })),
  ];
  return { query, setQuery, setArea, selectedSet, all, activeArea, results, areas, visibleIds: allIds(results) };
}

export function SelectionDirectory({
  context,
  props: input,
}: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  const { query, setQuery, setArea, selectedSet, all, activeArea, results, areas, visibleIds } = useSelection(input);
  if (!input?.groups) return null;
  const handlers = selectionHandlers(input, visibleIds, selectedSet);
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
        visibleCount={visibleIds.length}
        visibleSelectedCount={visibleIds.filter((id) => selectedSet.has(id)).length}
        onSelectAll={handlers.selectVisible}
        onClear={handlers.clear}
        disabled={disabled}
      />
      <div className="grid min-w-0 gap-4 border-t border-line pt-4 lg:grid-cols-[minmax(9rem,13rem)_minmax(0,1fr)] lg:gap-6">
        <AreaFilter context={context} areas={areas} activeArea={activeArea} onChange={setArea} />
        <SelectionResults
          context={context}
          groups={results}
          selectedSet={selectedSet}
          onToggle={input.onToggle}
          disabled={disabled}
          emptyMessage={input.emptyMessage ?? t("no-match")}
        />
      </div>
    </div>
  );
}
