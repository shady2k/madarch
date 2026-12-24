import { t } from "./messages.ts";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  searchCommands,
  type UiButtonProps,
  objectHrefForOperation,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
  type UiSearchProps,
} from "@madarch/contract-ui";
import { filterHits, groupLabel, hitsFromData, loadHitsFromOperations, type SearchHit } from "./search.ts";

function propString(raw: UiSearchProps, key: "placeholder" | "label" | "query", fallback: string): string {
  const value = raw[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}
const propLimit = (raw: UiSearchProps): number =>
  typeof raw.limit === "number" && Number.isInteger(raw.limit) && raw.limit > 0 ? raw.limit : 20;
function hitHref(hit: SearchHit, operations: UiComponentContext["operations"]): string | undefined {
  if (hit.href) return hit.href;
  if (hit.operation && hit.id) return objectHrefForOperation(operations, hit.operation, hit.id);
  return hit.operation ? hashHref("operation", hit.operation) : undefined;
}

type HitRowProps = {
  readonly hit: SearchHit;
  readonly operations: UiComponentContext["operations"];
  readonly onSelect: () => void;
};
function HitRow({ hit, operations, onSelect }: HitRowProps): ReactElement {
  const href = hitHref(hit, operations);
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

type HitGroupProps = {
  readonly groupKey: string;
  readonly title: string;
  readonly items: readonly SearchHit[];
  readonly operations: UiComponentContext["operations"];
  readonly onSelect: () => void;
};
function HitGroup({ groupKey, title, items, operations, onSelect }: HitGroupProps): ReactElement {
  return (
    <section data-search-group={groupKey}>
      <h3 className="mb-1 mt-2 px-2 text-small font-semibold uppercase tracking-wide text-muted first:mt-0">{title}</h3>
      <ul className="m-0 list-none p-0">
        {items.map((hit, idx) => (
          <HitRow key={`${hit.id ?? hit.title}-${String(idx)}`} hit={hit} operations={operations} onSelect={onSelect} />
        ))}
      </ul>
    </section>
  );
}

type ResultsPanelProps = {
  readonly query: string;
  readonly matches: readonly SearchHit[];
  readonly operations: UiComponentContext["operations"];
  readonly floating: boolean;
  readonly onSelect: () => void;
};
function ResultsPanel({ query, matches, operations, floating, onSelect }: ResultsPanelProps): ReactElement | null {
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
  const grouped = new Map<string, { label: string; items: SearchHit[] }>();
  for (const hit of matches) {
    const existing = grouped.get(hit.groupKey);
    if (existing) existing.items.push(hit);
    else grouped.set(hit.groupKey, { label: groupLabel(hit, operations), items: [hit] });
  }
  return (
    <div className={`flex flex-col gap-2 ${containerClass}`}>
      {[...grouped].map(([groupKey, group]) => (
        <HitGroup
          key={groupKey}
          groupKey={groupKey}
          title={group.label}
          items={group.items}
          operations={operations}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

function useSearchHits(
  context: UiComponentContext,
  active: boolean,
  raw: UiSearchProps,
): readonly SearchHit[] | undefined {
  const glossaryOp = typeof raw.glossaryOperation === "string" ? raw.glossaryOperation : undefined;
  const [hits, setHits] = useState<readonly SearchHit[] | undefined>(() =>
    context.data !== undefined
      ? hitsFromData(context.data, glossaryOp, raw.collections, context.operations)
      : undefined,
  );
  const ctxRef = useRef(context);
  const rawRef = useRef(raw);
  ctxRef.current = context;
  rawRef.current = raw;
  useEffect(() => {
    if (hits !== undefined || !active) return;
    const controller = new AbortController();
    void loadHitsFromOperations(ctxRef.current, controller.signal, rawRef.current).then((loaded) => {
      if (!controller.signal.aborted) setHits(loaded);
    });
    return () => {
      controller.abort();
    };
  }, [active, context.operations, hits]);
  return hits;
}

function Commands({ context, query, onSelect }: { context: UiComponentContext; query: string; onSelect: () => void }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const commands = useSyncExternalStore(searchCommands.subscribe, searchCommands.read);
  const matches = commands.filter((command) => command.label().toLowerCase().includes(query.trim().toLowerCase()));
  if (!matches.length) return null;
  return (
    <div className="ui-search-commands grid bg-page p-2">
      {matches.map((command) => (
        <Button
          key={command.id}
          variant="ghost"
          onClick={() => {
            onSelect();
            command.run();
          }}
        >
          {command.label()}
        </Button>
      ))}
    </div>
  );
}

export default function SearchComponent({ context, props }: UiReactComponentProps<UiSearchProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSearchProps;
  const shellSearch = raw.shellSearch ?? true;
  const [query, setQuery] = useState(() => propString(raw, "query", ""));
  const hits = useSearchHits(context, Boolean(query.trim()), raw);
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
      <div className={raw.commandsOpen ? "absolute inset-x-0 top-full z-50" : ""}>
        {raw.commandsOpen ? <Commands context={context} query={query} onSelect={handleSelect} /> : null}
        <div className="ui-search-results" aria-live="polite">
          <ResultsPanel
            query={query}
            matches={matches}
            operations={context.operations}
            floating={shellSearch}
            onSelect={handleSelect}
          />
        </div>
      </div>
    </div>
  );
}
