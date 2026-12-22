import { useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import { GlossaryAboutViewSheet, type GlossaryAboutViewProps } from "./about-view-sheet.tsx";
import { t } from "./messages.ts";
import { facetValuesOf, matchesTerm, type GlossaryEnv, type GlossaryTerm } from "./model.ts";
import { FilterRow, GlossaryBoard, TermRow } from "./parts.tsx";
import { GlossaryToolbar, type GlossaryViewMode } from "./toolbar.tsx";
import { useGlossaryUrlState } from "./url-state.ts";

function Results(p: {
  readonly env: GlossaryEnv;
  readonly view: GlossaryViewMode;
  readonly terms: readonly GlossaryTerm[];
  readonly onOpen: (t: GlossaryTerm) => void;
}): ReactElement {
  if (!p.terms.length) return <p className="m-0 py-4 text-[var(--fs-small)] text-muted">{t("empty")}</p>;
  if (p.view === "board") return <GlossaryBoard env={p.env} terms={p.terms} onOpen={p.onOpen} />;
  return (
    <div className="min-w-0">
      {p.terms.map((term) => (
        <TermRow
          key={term.id}
          env={p.env}
          term={term}
          onOpen={() => {
            p.onOpen(term);
          }}
        />
      ))}
    </div>
  );
}

type UrlState = ReturnType<typeof useGlossaryUrlState>;
function RecordsControls(p: {
  readonly env: GlossaryEnv;
  readonly s: UrlState;
  readonly facetValues: readonly string[];
  readonly toolbarRef: RefObject<HTMLDivElement | null>;
  readonly onAbout: () => void;
}): ReactElement {
  const { s } = p;
  return (
    <>
      <GlossaryToolbar
        context={p.env.context}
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
      {s.filtersOpen && s.facetKey ? (
        <FilterRow
          env={p.env}
          values={p.facetValues}
          facetFilter={s.facetFilter}
          onChange={(st) => {
            if (s.facetKey) s.patch({ [s.facetKey]: st });
          }}
        />
      ) : null}
    </>
  );
}

interface RecordsProps {
  readonly env: GlossaryEnv;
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
    onOpenAboutType: p.onOpenAboutType,
    context: p.env.context,
    onReturnFocus: () => toolbarRef.current?.querySelector<HTMLElement>("[data-testid=glossary-view-menu]") ?? null,
    view: s.view,
    explicitView: s.explicitView,
    query: s.query,
    statusFilter: s.facetFilter,
    shown,
    total: p.total,
    onView: (view) => {
      s.patch({ view });
    },
    onResetFilters: () => {
      s.patch({ q: "", ...(s.facetKey ? { [s.facetKey]: "" } : {}) });
    },
    fields: p.env.schema?.fields,
    descriptor: p.env.descriptor,
  };
}

export function RecordsPanel(p: RecordsProps): ReactElement {
  const s = useGlossaryUrlState(p.env.bindings?.pageId, p.env.schema);
  const [aboutOpen, setAboutOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const facetValues = useMemo(() => facetValuesOf(p.env.schema, p.terms), [p.env.schema, p.terms]);
  const filtered = useMemo(
    () => p.terms.filter((term) => matchesTerm(term, s.query, s.facetFilter)),
    [p.terms, s.query, s.facetFilter],
  );
  const close = () => {
    setAboutOpen(false);
  };
  const aboutProps = buildAboutProps(p, s, filtered.length, aboutOpen, close, toolbarRef);
  return (
    <>
      <RecordsControls
        env={p.env}
        s={s}
        facetValues={facetValues}
        toolbarRef={toolbarRef}
        onAbout={() => {
          setAboutOpen(true);
        }}
      />
      <Results env={p.env} view={s.view} terms={filtered} onOpen={p.onOpen} />
      <GlossaryAboutViewSheet {...aboutProps} />
    </>
  );
}
