import { t } from "./messages.ts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
  type UiSearchProps,
} from "@madarch/contract-ui";
import { filterHits, hitsFromData, loadHitsFromOperations, type SearchHit } from "./search.ts";

function propString(raw: UiSearchProps, key: "placeholder" | "label" | "query", fallback: string): string {
  const value = raw[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}

function propLimit(raw: UiSearchProps): number {
  return typeof raw.limit === "number" && Number.isInteger(raw.limit) && raw.limit > 0 ? raw.limit : 20;
}

function hitHref(hit: SearchHit): string | undefined {
  if (hit.operation && hit.id) return hashHref("collection", hit.operation, hit.id);
  if (hit.operation) return hashHref("operation", hit.operation);
  return undefined;
}

function HitRow({ hit, onSelect }: { readonly hit: SearchHit; readonly onSelect: () => void }): ReactElement {
  const href = hitHref(hit);
  return (
    <li data-search-kind={hit.kind}>
      <div className="rounded-[var(--radius-row)] px-2 py-1.5 hover:bg-[var(--surface-hover)]">
        {href ? (
          <a
            href={href}
            className="block [overflow-wrap:anywhere] font-medium text-ink no-underline"
            onClick={onSelect}
          >
            {hit.title}
          </a>
        ) : (
          <span className="block [overflow-wrap:anywhere] font-medium text-ink">{hit.title}</span>
        )}
        {hit.snippet ? <p className="m-0 [overflow-wrap:anywhere] text-small text-muted">{hit.snippet}</p> : null}
      </div>
    </li>
  );
}

function HitGroup({
  kind,
  title,
  items,
  onSelect,
}: {
  readonly kind: "entity" | "glossary";
  readonly title: string;
  readonly items: readonly SearchHit[];
  readonly onSelect: () => void;
}): ReactElement {
  return (
    <section data-search-group={kind === "glossary" ? "glossary" : "entities"}>
      <h3 className="mb-1 mt-2 px-2 text-small font-semibold uppercase tracking-wide text-muted first:mt-0">{title}</h3>
      <ul className="m-0 list-none p-0">
        {items.map((hit, idx) => (
          <HitRow key={`${hit.id ?? hit.title}-${String(idx)}`} hit={hit} onSelect={onSelect} />
        ))}
      </ul>
    </section>
  );
}

function ResultsPanel({
  query,
  matches,
  floating,
  onSelect,
}: {
  readonly query: string;
  readonly matches: readonly SearchHit[];
  readonly floating: boolean;
  readonly onSelect: () => void;
}): ReactElement | null {
  if (!query.trim()) return null;
  const containerClass = floating
    ? "absolute left-0 right-0 top-full z-50 mt-1.5 max-h-[360px] overflow-y-auto overflow-x-hidden rounded-[var(--radius-card)] border border-line bg-page p-2 text-left shadow-[var(--shadow-high)]"
    : "mt-1.5 rounded-[var(--radius-card)] border border-line bg-page p-2 text-left";
  if (!matches.length) {
    return (
      <div className={containerClass}>
        <p className="m-0 px-2 py-1 text-small text-muted">{t("no-results-found")}</p>
      </div>
    );
  }
  const entities = matches.filter((hit) => hit.kind === "entity");
  const glossary = matches.filter((hit) => hit.kind === "glossary");
  return (
    <div className={`flex flex-col gap-2 ${containerClass}`}>
      {entities.length ? <HitGroup kind="entity" title={t("entities")} items={entities} onSelect={onSelect} /> : null}
      {glossary.length ? <HitGroup kind="glossary" title={t("glossary")} items={glossary} onSelect={onSelect} /> : null}
    </div>
  );
}

function useSearchHits(
  context: UiComponentContext,
  active: boolean,
  glossaryOp?: string,
): readonly SearchHit[] | undefined {
  const [hits, setHits] = useState<readonly SearchHit[] | undefined>(() =>
    context.data !== undefined ? hitsFromData(context.data, glossaryOp) : undefined,
  );
  const ctxRef = useRef(context);
  ctxRef.current = context;
  useEffect(() => {
    if (hits !== undefined || !active) return;
    const controller = new AbortController();
    void loadHitsFromOperations(ctxRef.current, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setHits(loaded);
    });
    return () => {
      controller.abort();
    };
  }, [active, context.operations, hits]);
  return hits;
}

export default function SearchComponent({ context, props }: UiReactComponentProps<UiSearchProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSearchProps;
  const glossaryOp = typeof raw.glossaryOperation === "string" ? raw.glossaryOperation : undefined;
  const shellSearch = raw.shellSearch ?? true;
  const [query, setQuery] = useState(() => propString(raw, "query", ""));
  const hits = useSearchHits(context, Boolean(query.trim()), glossaryOp);
  const Input = context.component<UiInputProps>("ui.input");
  const matches = hits && query.trim() ? filterHits(hits, query, propLimit(raw)) : [];
  const handleSelect = () => {
    setQuery("");
    raw.onNavigate?.();
  };

  return (
    <div className="ui-search relative w-full min-w-0">
      <Input
        id={`ui-search-${context.instanceId}`}
        type="search"
        shellSearch={shellSearch}
        placeholder={propString(raw, "placeholder", t("search-pages-and-entities"))}
        aria-label={propString(raw, "label", t("search"))}
        data-testid="top-search"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <div className="ui-search-results" aria-live="polite">
        <ResultsPanel query={query} matches={matches} floating={shellSearch} onSelect={handleSelect} />
      </div>
    </div>
  );
}
