import { useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { GlossaryAboutViewSheet, type GlossaryAboutViewProps } from "./about-view-sheet.tsx";
import { t } from "./messages.ts";
import { matchesTerm, type GlossaryTerm } from "./model.ts";
import { FilterRow, GlossaryBoard, TermRow } from "./parts.tsx";
import { GlossaryToolbar, type GlossaryViewMode } from "./toolbar.tsx";
import { useGlossaryUrlState } from "./url-state.ts";

interface ResultsProps {
  readonly context: UiComponentContext;
  readonly view: GlossaryViewMode;
  readonly terms: readonly GlossaryTerm[];
  readonly onOpen: (term: GlossaryTerm) => void;
}

function Results({ context, view, terms, onOpen }: ResultsProps): ReactElement {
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

type UrlState = ReturnType<typeof useGlossaryUrlState>;
function RecordsControls(p: {
  readonly context: UiComponentContext;
  readonly s: UrlState;
  readonly toolbarRef: RefObject<HTMLDivElement | null>;
  readonly onAbout: () => void;
}): ReactElement {
  const { s } = p;
  return (
    <>
      <GlossaryToolbar
        context={p.context}
        toolbarRef={p.toolbarRef}
        view={s.view}
        onView={(view) => {
          s.patch({ view });
        }}
        onAbout={p.onAbout}
        query={s.query}
        onQuery={(q) => {
          s.patch({ q });
        }}
        filtersOpen={s.filtersOpen}
        onToggleFilters={() => {
          s.setFiltersOpen((prev) => !prev);
        }}
      />
      {s.filtersOpen ? (
        <FilterRow
          context={p.context}
          statusFilter={s.statusFilter}
          onChange={(st) => {
            s.patch({ "facet.status": st });
          }}
        />
      ) : null}
    </>
  );
}

interface RecordsProps {
  readonly context: UiComponentContext;
  readonly terms: readonly GlossaryTerm[];
  readonly total: number;
  readonly onOpen: (term: GlossaryTerm) => void;
  readonly onOpenAboutType: () => void;
}

function buildAboutProps(
  p: RecordsProps,
  s: UrlState,
  shown: number,
  open: boolean,
  onClose: () => void,
  toolbarRef: RefObject<HTMLDivElement | null>,
): GlossaryAboutViewProps {
  return {
    open,
    onClose,
    onReturnFocus: () => toolbarRef.current?.querySelector<HTMLElement>("[data-testid=glossary-view-menu]") ?? null,
    onOpenAboutType: p.onOpenAboutType,
    context: p.context,
    view: s.view,
    explicitView: s.explicitView,
    query: s.query,
    statusFilter: s.statusFilter,
    shown,
    total: p.total,
    onView: (view) => {
      s.patch({ view });
    },
    onResetFilters: () => {
      s.patch({ q: "", "facet.status": "" });
    },
  };
}

export function RecordsPanel(p: RecordsProps): ReactElement {
  const s = useGlossaryUrlState();
  const [aboutOpen, setAboutOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const filtered = useMemo(
    () => p.terms.filter((term) => matchesTerm(term, s.query, s.statusFilter)),
    [p.terms, s.query, s.statusFilter],
  );
  const aboutProps = buildAboutProps(
    p,
    s,
    filtered.length,
    aboutOpen,
    () => {
      setAboutOpen(false);
    },
    toolbarRef,
  );
  return (
    <>
      <RecordsControls
        context={p.context}
        s={s}
        toolbarRef={toolbarRef}
        onAbout={() => {
          setAboutOpen(true);
        }}
      />
      <Results context={p.context} view={s.view} terms={filtered} onOpen={p.onOpen} />
      <GlossaryAboutViewSheet {...aboutProps} />
    </>
  );
}
