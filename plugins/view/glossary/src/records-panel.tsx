import { useMemo, useState, type ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { matchesTerm, type GlossaryTerm } from "./model.ts";
import { FilterRow, GlossaryBoard, TermRow } from "./parts.tsx";
import { GlossaryToolbar } from "./toolbar.tsx";

function Results({
  context,
  view,
  terms,
  onOpen,
}: {
  readonly context: UiComponentContext;
  readonly view: string;
  readonly terms: readonly GlossaryTerm[];
  readonly onOpen: (term: GlossaryTerm) => void;
}): ReactElement {
  if (!terms.length) return <p className="m-0 py-4 text-[var(--fs-small)] text-muted">{t("empty")}</p>;
  if (view === "board") return <GlossaryBoard context={context} terms={terms} onOpen={onOpen} />;
  return (
    <div className="min-w-0">
      {terms.map((term) => (
        <TermRow
          key={term.id}
          context={context}
          term={term}
          onOpen={() => {
            onOpen(term);
          }}
        />
      ))}
    </div>
  );
}

export function RecordsPanel({
  context,
  terms,
  onOpen,
}: {
  readonly context: UiComponentContext;
  readonly terms: readonly GlossaryTerm[];
  readonly onOpen: (term: GlossaryTerm) => void;
}): ReactElement {
  const [view, setView] = useState("list");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtered = useMemo(
    () => terms.filter((term) => matchesTerm(term, query, statusFilter)),
    [terms, query, statusFilter],
  );
  return (
    <>
      <GlossaryToolbar
        context={context}
        view={view}
        onView={setView}
        query={query}
        onQuery={setQuery}
        filtersOpen={filtersOpen}
        onToggleFilters={() => {
          setFiltersOpen((p) => !p);
        }}
      />
      {filtersOpen ? <FilterRow context={context} statusFilter={statusFilter} onChange={setStatusFilter} /> : null}
      <Results context={context} view={view} terms={filtered} onOpen={onOpen} />
    </>
  );
}
