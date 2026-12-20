import { useEffect, useState, type ReactElement } from "react";
import { hashHref, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { Input, ListItem, Paragraph, PlainList, SmallTitle, Stack, Text, TextLink } from "@madarch/ui-primitives";
import { filterHits, hitsFromData, loadHitsFromOperations, type SearchHit } from "./search.ts";

function propString(props: UiComponentContext["props"], key: string, fallback: string): string {
  const value = props?.[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}

function propLimit(props: UiComponentContext["props"]): number {
  const raw = props?.limit;
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : 20;
}

function hitHref(hit: SearchHit): string | undefined {
  if (hit.operation && hit.id) return hashHref("collection", hit.operation, hit.id);
  if (hit.operation) return hashHref("operation", hit.operation);
  return undefined;
}

function HitGroup({ kind, title, items }: { kind: "entity" | "glossary"; title: string; items: readonly SearchHit[] }) {
  return (
    <section data-search-group={kind === "glossary" ? "glossary" : "entities"}>
      <SmallTitle className="mb-1 mt-2 px-2 uppercase tracking-wide text-muted first:mt-0">{title}</SmallTitle>
      <PlainList>
        {items.map((hit, idx) => {
          const href = hitHref(hit);
          return (
            <ListItem key={`${hit.id ?? hit.title}-${String(idx)}`} data-search-kind={hit.kind}>
              <div className="rounded-[var(--radius-row)] px-2 py-1.5 hover:bg-[var(--surface-hover)]">
                {href ? (
                  <TextLink href={href} className="block font-medium no-underline">
                    {hit.title}
                  </TextLink>
                ) : (
                  <Text className="block font-medium text-ink">{hit.title}</Text>
                )}
                {hit.snippet ? <Paragraph className="text-small text-muted">{hit.snippet}</Paragraph> : null}
              </div>
            </ListItem>
          );
        })}
      </PlainList>
    </section>
  );
}

function ResultsPanel({ query, matches }: { query: string; matches: readonly SearchHit[] }): ReactElement | null {
  if (!query.trim()) return null;
  if (!matches.length) return <Paragraph className="px-2 py-1 text-small text-muted">No results found.</Paragraph>;
  const entities = matches.filter((hit) => hit.kind === "entity");
  const glossary = matches.filter((hit) => hit.kind === "glossary");
  return (
    <Stack gap={2} className="mt-1.5 rounded-[var(--radius-card)] border border-line bg-page p-2">
      {entities.length ? <HitGroup kind="entity" title="Entities" items={entities} /> : null}
      {glossary.length ? <HitGroup kind="glossary" title="Glossary" items={glossary} /> : null}
    </Stack>
  );
}

export default function SearchComponent({ context }: UiReactComponentProps): ReactElement {
  const glossaryOp = typeof context.props?.glossaryOperation === "string" ? context.props.glossaryOperation : undefined;
  const limit = propLimit(context.props);
  const [query, setQuery] = useState(() => propString(context.props, "query", ""));
  const [hits, setHits] = useState<readonly SearchHit[] | undefined>(() =>
    context.data !== undefined ? hitsFromData(context.data, glossaryOp) : undefined,
  );

  useEffect(() => {
    if (hits !== undefined || !query.trim()) return;
    const controller = new AbortController();
    void loadHitsFromOperations(context, controller.signal).then((loaded) => {
      if (!controller.signal.aborted && !context.signal.aborted) setHits(loaded);
    });
    return () => {
      controller.abort();
    };
  }, [context, hits, query]);

  const matches = hits && query.trim() ? filterHits(hits, query, limit) : [];
  return (
    <div className="ui-search shell-search">
      <Input
        id={`ui-search-${context.instanceId}`}
        type="search"
        shellSearch
        placeholder={propString(context.props, "placeholder", "Search entities and glossary…")}
        aria-label={propString(context.props, "label", "Search")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <div className="ui-search-results" aria-live="polite">
        <ResultsPanel query={query} matches={matches} />
      </div>
    </div>
  );
}
