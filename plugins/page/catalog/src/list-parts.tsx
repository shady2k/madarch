import type { ReactElement } from "react";
import type { UiComponentContext, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { formatAreaCounts, type CatalogEntry } from "./model.ts";
import { EntryRow } from "./entry-row.tsx";
import type { CatalogState } from "./state.ts";

export function SectionEntries({
  context,
  items,
  onInspect,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly CatalogEntry[];
  readonly onInspect: (entry: CatalogEntry, trigger: HTMLElement | null) => void;
}): ReactElement {
  return (
    <>
      {items.map((entry) => (
        <EntryRow
          key={entry.listOp}
          context={context}
          entry={entry}
          onInspect={(trigger) => {
            onInspect(entry, trigger);
          }}
        />
      ))}
    </>
  );
}

export function CatalogToolbar({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const searchChange = (event: { target: { value: string } }) => {
    state.setQuery(event.target.value);
  };
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
      <Input
        type="search"
        aria-label={t("search-placeholder")}
        placeholder={t("search-placeholder")}
        value={state.query}
        className="w-full min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1"
        onChange={searchChange}
      />
      <span
        className="justify-self-end whitespace-nowrap tabular-nums text-[var(--fs-small)] text-secondary"
        data-testid="catalog-summary"
      >
        {formatAreaCounts(state.visible)}
      </span>
    </div>
  );
}
