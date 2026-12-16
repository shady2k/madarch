import { useEffect, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { command, CommandError } from './command.js';
import type { Navigation } from '../client.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Button } from './ui/button.js';
import { FilterBar, FilterField } from './ui/filter-bar.js';
import { Input } from './ui/input.js';
import { SearchGroupTitle, SearchResultLink, SearchResults } from './ui/search-results.js';
import { Metadata, Paragraph, Stack, Text } from './ui/typography.js';
import { follow } from './relations.js';
import type { SectionContext } from './types.js';

const RESULTS_CONTROL = {
  testId: "search-page-results",
} as const;

/** One row of the search's answer: the entity and the line it is shown by. */
export interface SearchHit {
  readonly node: Record<string, unknown>;
  readonly line: string;
  /** The text of the field the words were found in: the answer's excerpt. */
  readonly matched: string;
}

/** One kind's answers: its name, the catalogue's word for it, how many it holds and its best rows. */
export interface SearchGroup {
  readonly kind: string;
  readonly label: string;
  readonly count: number;
  readonly results: readonly SearchHit[];
}

interface GraphSearchAnswer {
  readonly data: {
    readonly hits: readonly {
      readonly ref: { readonly uid: string };
      readonly kind: string;
      readonly label: string;
      readonly match: { readonly preview?: unknown };
    }[];
    readonly total: number;
    readonly kindCounts?: Readonly<Record<string, number>>;
  };
}

export async function askSearch(base: string, text: string, kinds: readonly string[] | undefined, perKind: number,
  navigation: Navigation | null, lang: string, signal?: AbortSignal,
): Promise<{ groups?: readonly SearchGroup[]; total?: number; failure?: string }> {
  const trimmed = text.trim();
  if (trimmed === '') return { groups: [], total: 0 };
  const params = new URLSearchParams({ query: trimmed, declaredOnly: 'true', includeCatalogue: 'true', limit: '50', lang });
  for (const kind of kinds ?? []) params.append('kinds', kind);
  try {
    const { data } = await command<GraphSearchAnswer>(base, `/api/graph/search?${params}`, { signal });
    const byKind = new Map<string, SearchHit[]>();
    for (const hit of data.hits) {
      const group = byKind.get(hit.kind) ?? [];
      byKind.set(hit.kind, group);
      const preview = hit.match.preview;
      const matched = typeof preview === 'object' && preview !== null && 'preview' in preview ? preview.preview : preview;
      group.push({ node: { id: hit.ref.uid, kind: hit.kind, label: hit.label }, line: hit.label, matched: typeof matched === 'string' ? matched : '' });
    }
    return { groups: [...byKind].map(([kind, hits]) => ({ kind,
      label: navigation?.kinds.find(entry => entry.kind === kind)?.many ?? kind,
      count: data.kindCounts?.[kind] ?? hits.length, results: hits.slice(0, perKind),
    })), total: data.total };
  } catch (error) {
    if (signal?.aborted || (error instanceof CommandError && error.code === 'offline')) return { groups: [] };
    return { failure: error instanceof Error ? error.message : String(error) };
  }
}

/** One row of the answers as the reader walks them with the arrow keys. */
export interface SearchRow {
  readonly href: string;
  readonly line: string;
  readonly kind: string;
  readonly label: string;
}

/** The rows of every group, in the order they are drawn: what the keyboard walks. */
export function rowsOf(groups: readonly SearchGroup[], base: string): SearchRow[] {
  const rows: SearchRow[] = [];
  for (const group of groups) {
    for (const hit of group.results) {
      if (typeof hit.node['kind'] !== 'string' || typeof hit.node['id'] !== 'string') continue;
      rows.push({
        href: `${base}/e/${encodeURIComponent(String(hit.node['kind']))}/${encodeURIComponent(String(hit.node['id']))}`,
        line: hit.line,
        kind: group.kind,
        label: group.label,
      });
    }
  }
  return rows;
}

/**
 * One answer: the entity's own name, and under it the matched line when it says more than the name (a commit's short hash
 * and its message, a kind's definition).
 */
function titleOfHit(hit: SearchHit): ReactElement {
  const label = typeof hit.node['label'] === 'string' ? hit.node['label'] : '';
  const excerpt = hit.matched === '' || hit.matched === label ? null : hit.matched;
  return (
    <>
      <Text data-testid="search-title">{label === '' ? hit.line : label}</Text>
      {excerpt === null ? null : <Text data-testid="search-excerpt">{excerpt}</Text>}
    </>
  );
}

/** The answers grouped by kind: each kind's word and count, its best rows, and the way to the whole answer. */
export function GroupsOf({ groups, base, open, resultsHref, testId, active = -1, total }: {
  readonly groups: readonly SearchGroup[];
  readonly base: string;
  readonly open: (path: string) => void;
  /** Where the whole answer stands, when the page is not already it. */
  readonly resultsHref?: string;
  readonly testId?: string;
  /** The row the arrow keys stand on: it is drawn as the active one. */
  readonly active?: number;
  readonly total?: number;
}): ReactElement {
  const { t } = useTranslation();
  let at = -1;
  return (
    <SearchResults data-testid={testId ?? 'search-results'}>
      {groups.map((group) => (
        <Stack unstyled key={group.kind}>
          <SearchGroupTitle>{`${group.kind === 'catalogue' ? t('knowledge.catalogueKinds') : group.label} · ${new Intl.NumberFormat().format(group.count)}`}</SearchGroupTitle>
          {group.results.map((hit) => {
            const href = typeof hit.node['kind'] === 'string' && typeof hit.node['id'] === 'string'
              ? `${base}/e/${encodeURIComponent(String(hit.node['kind']))}/${encodeURIComponent(String(hit.node['id']))}`
              : undefined;
            at += 1;
            const here = at === active;
            return href === undefined
              ? <Paragraph key={hit.line}>{hit.line}</Paragraph>
              : <SearchResultLink key={href} active={here} aria-current={here ? 'true' : undefined} data-testid="search-row" href={href} {...follow(open, href)}>{titleOfHit(hit)}</SearchResultLink>;
          })}
        </Stack>
      ))}
      {resultsHref === undefined ? null : (
        <SearchResultLink active={false} href={base + resultsHref} {...follow(open, base + resultsHref)} data-testid="search-all">
          {t('knowledge.searchAll', { count: total ?? groups.reduce((sum, group) => sum + group.count, 0) })}
        </SearchResultLink>
      )}
    </SearchResults>
  );
}

/** The search of a results page: the text its address names, asked once, drawn as the groups of its kinds. */
function SearchPageSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  // The words the address named, so the empty answer says what was searched rather than claiming nothing anywhere.
  const words = context.routeParams?.['text'] ?? '';
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof askSearch>>>();
  const { base, navigation, language } = context;
  useEffect(() => {
    const request = new AbortController();
    setAnswer(undefined);
    void askSearch(base, words, undefined, 20, navigation, language, request.signal).then(result => {
      if (!request.signal.aborted) setAnswer(result);
    });
    return () => request.abort();
  }, [base, words, navigation, language]);
  const groups = answer?.groups ?? [];
  return (
    <Stack>
      <Metadata>{t('knowledge.searchResults')}</Metadata>
      {answer?.failure === undefined ? null : <Alert variant="problem" data-testid="search-failure"><AlertDescription>{answer.failure}</AlertDescription></Alert>}
      {answer?.groups === undefined ? null : groups.length === 0 ? <Paragraph>{t('knowledge.searchEmpty', { text: words })}</Paragraph> : <GroupsOf groups={groups} base={context.base} open={context.open} testId={RESULTS_CONTROL.testId} />}
    </Stack>
  );
}

/** The search section of a template: its own field and answers, for a page that holds one. */
export function SearchSection({ context }: { readonly context: SectionContext }): ReactElement {
  return context.section.params['results'] === true ? <SearchPageSection context={context} /> : <SearchField context={context} />;
}

function SearchField({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [groups, setGroups] = useState<readonly SearchGroup[] | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const kinds = Array.isArray(context.section.params['kinds']) ? (context.section.params['kinds'] as string[]).filter((one) => typeof one === 'string') : undefined;
  const ask = async (): Promise<void> => {
    const result = await askSearch(context.base, text, kinds, 10, context.navigation, context.language);
    if (result.failure !== undefined) { setFailed(result.failure); return; }
    setFailed(undefined);
    setGroups(result.groups);
  };
  return (
    <Stack>
      <FilterBar>
        <FilterField>
          {t('knowledge.searchLabel')}
          <Input value={text} aria-label={t('knowledge.searchLabel')} data-testid="page-search" placeholder={t('knowledge.searchPlaceholder')} onChange={(event) => { setText(event.target.value); }} onKeyDown={(event) => { if (event.key === 'Enter') void ask(); }} />
        </FilterField>
        <Button variant="default" size="sm" onClick={() => { void ask(); }}>{t('knowledge.searchButton')}</Button>
      </FilterBar>
      {failed === undefined ? null : <Alert variant="problem" data-testid="search-failure"><AlertDescription>{failed}</AlertDescription></Alert>}
      {groups === undefined ? null : (groups.length === 0 ? <Paragraph>{t('knowledge.searchEmpty')}</Paragraph> : <GroupsOf groups={groups} base={context.base} open={context.open} />)}
    </Stack>
  );
}
