/**
 * The app's addresses (decision 0036, section 7): `/` is the home, `/e/<kind>/<id>` an entity, `/p/<template>` a
 * template bound to no entity. A query parameter binds a variable the template declares, and `lang` and `role` are the
 * reader's own: they are passed to the page's operation, never stored in it.
 *
 * The catalogue, the glossary, the problems, the sources, the product's settings, the runs and the preparation panel are
 * product templates at their own addresses (`/p/catalogue`, `/p/glossary`, `/p/problems`, `/p/sources`, `/p/settings`,
 * `/p/runs`, `/p/prepare`), and one fill run is another (`/p/run?run=<id>`). The kit is the frame's own placeholder.
 */
import { CATALOGUE_KIND, type PageAddress } from '../../../src/page-contract/index.js';
import { entityAddress } from '../../../src/page-contract/diagram-links.js';
export { entityAddress };

/**
 * The frame's own sections, by the address each stands at. The app answers `/`, `/e/` and `/p/` (decision 0036, section
 * 7); only the kit is still a frame page, and every other address is a template the product's files hold.
 */
export const FRAME_PAGES = {
  kit: '/p/kit',
} as const;

/** Every page the frame's sidebar links to: the placeholder above and the product templates the frame draws. */
export const PAGE_ADDRESSES = {
  ...FRAME_PAGES,
  catalogue: '/p/catalogue',
  glossary: '/p/glossary',
  problems: '/p/problems',
  sources: '/p/sources',
  settings: '/p/settings',
  runs: '/p/runs',
  logs: '/p/logs',
} as const;

/**
 * The Logs page: every log madarch keeps, filtered and followed live. A `run` filters it to one run, and `q`, `level` and
 * `source` narrow it further — the run journal links a failure straight to the row that states it, and the run page's own
 * link names the trace, which the source menu's «Все» does not promise (ALX-3959).
 */
export function logsAddress(run?: string, options: { readonly q?: string; readonly level?: string; readonly source?: string } = {}): string {
  const query = new URLSearchParams();
  if (run !== undefined && run !== '') query.set('run', run);
  if (options.q !== undefined && options.q !== '') query.set('q', options.q);
  if (options.level !== undefined && options.level !== '') query.set('level', options.level);
  if (options.source !== undefined && options.source !== '') query.set('source', options.source);
  const text = query.toString();
  return text === '' ? PAGE_ADDRESSES.logs : `${PAGE_ADDRESSES.logs}?${text}`;
}

/** The runs page: the history of fills, always reachable, and the way to choose a new fill. */
export const RUNS_PAGE = '/p/runs';

/** The preparation panel for a set of kinds; `pluginsOnly` leaves the agent's fields unfilled. */
export function prepareAddress(kinds: readonly string[], pluginsOnly = false, wizard = false): string {
  const query = new URLSearchParams({ kinds: [...new Set(kinds)].sort().join(',') });
  if (pluginsOnly) query.set('pluginsOnly', '1');
  if (wizard) query.set('wizard', '1');
  return `/p/prepare?${query.toString()}`;
}

/**
 * The catalogue's filter slice, as its address carries it (ALX-3088): the search, the chosen area, the two filters and the
 * «only kinds with records» switch are the page's own state, and the address is where a reload or a Back finds them again.
 */
export interface CatalogueSlice {
  readonly select?: boolean;
  readonly kinds?: readonly string[];
  readonly q?: string;
  readonly area?: string;
  readonly taken?: string;
  readonly fill?: string;
  readonly records?: boolean;
}

/** The filter slice an address's query holds; a value the page does not offer falls back to «any». */
export function catalogueFiltersOf(search: string): { readonly q: string; readonly area: string; readonly taken: string; readonly fill: string; readonly records: boolean } {
  const query = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const taken = query.get('taken') ?? 'any';
  const fill = query.get('fill') ?? 'any';
  return {
    q: query.get('q') ?? '',
    area: query.get('area') ?? '',
    taken: taken === 'in' || taken === 'out' ? taken : 'any',
    fill: fill === 'plugins' || fill === 'agent' ? fill : 'any',
    records: query.get('records') === '1',
  };
}

/**
 * The catalogue's address with the slice it holds: the selection mode and the kinds it names, then the filters. One
 * writer, so a press on a filter never drops a selection and a press on a kind never drops a filter.
 */
export function catalogueAddress(slice: CatalogueSlice = {}): string {
  const query = new URLSearchParams();
  if (slice.select === true) query.set('select', '1');
  const kinds = [...new Set(slice.kinds ?? [])].filter((kind) => kind !== '').sort();
  if (kinds.length > 0) query.set('kinds', kinds.join(','));
  if (slice.q !== undefined && slice.q !== '') query.set('q', slice.q);
  if (slice.area !== undefined && slice.area !== '') query.set('area', slice.area);
  if (slice.taken !== undefined && slice.taken !== 'any') query.set('taken', slice.taken);
  if (slice.fill !== undefined && slice.fill !== 'any') query.set('fill', slice.fill);
  if (slice.records === true) query.set('records', '1');
  const text = query.toString();
  return text === '' ? PAGE_ADDRESSES.catalogue : `${PAGE_ADDRESSES.catalogue}?${text}`;
}

/**
 * The catalogue's filter slice as the address carries it: the parameters the page keeps for a reload and a Back, and the
 * ones a press of the page's own filters writes (ALX-3088).
 */
export const CATALOGUE_FILTER_PARAMS = ['q', 'area', 'taken', 'fill', 'records'] as const;

/** Every parameter the catalogue's own state owns: the slice above, and the two the frame hands the page as variables. */
const CATALOGUE_SLICE_PARAMS = ['select', 'kinds', ...CATALOGUE_FILTER_PARAMS] as const;

/**
 * The catalogue's own state as an address carries it (ALX-3148, item 2): whether the page stands in selection mode, and the
 * kinds it names. A press on a checkbox writes the address the way a press on a filter does — the page it stands on keeps
 * drawing, and the graph is not asked again.
 */
export function catalogueChoiceOf(search: string): { readonly select: boolean; readonly kinds: readonly string[] } {
  const query = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const kinds = (query.get('kinds') ?? '').split(',').filter((kind) => kind !== '').sort();
  return { select: query.get('select') === '1', kinds };
}

/**
 * The event the frame dispatches when a page's address moves without its route moving (a filter's press, a menu press that
 * clears the slice): the answer stands, and a page that keeps its state in the address follows it (ALX-3122).
 */
export const ADDRESS_EVENT = 'madarch:address';

/**
 * The address a page is composed for (ALX-3122): the catalogue's whole slice — its filters, its selection mode and the kinds
 * it names — is the page's own state, so a change to it alone never re-composes or re-asks the page a reader is filtering
 * (ALX-3148, item 2: a press on a checkbox is no page load). Every other address is its own route: the query parameters a
 * page's template declares, a run's id and a reader's `lang` and `role` stay part of it.
 */
export function routeOf(path: string): string {
  const at = path.indexOf('?');
  const pathname = at < 0 ? path : path.slice(0, at);
  if (pathname !== PAGE_ADDRESSES.catalogue) return path;
  const query = new URLSearchParams(at < 0 ? '' : path.slice(at + 1));
  for (const name of CATALOGUE_SLICE_PARAMS) query.delete(name);
  // The keys are sorted, so two addresses that keep the same slice are one route whatever order their presses wrote.
  const kept = [...query.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const rest = new URLSearchParams(kept).toString();
  return rest === '' ? pathname : `${pathname}?${rest}`;
}

/**
 * The address a press of the catalogue's own filters leaves (ALX-3122): the address in front with its slice replaced, and
 * every other parameter it carries — a reader's `lang` and `role` — kept as it was.
 */
export function withCatalogueSlice(href: string, slice: CatalogueSlice = {}): string {
  const at = href.indexOf('?');
  const pathname = at < 0 ? href : href.slice(0, at);
  const kept = new URLSearchParams(at < 0 ? '' : href.slice(at + 1));
  for (const name of CATALOGUE_SLICE_PARAMS) kept.delete(name);
  const pressed = new URLSearchParams(catalogueAddress(slice).split('?')[1] ?? '');
  for (const [name, value] of pressed) kept.set(name, value);
  const text = kept.toString();
  return text === '' ? pathname : `${pathname}?${text}`;
}

/** The catalogue in selection mode with these kinds checked; the server adds their prerequisites. */
export function catalogueSelectionAddress(kinds: readonly string[] = []): string {
  return catalogueAddress({ select: true, kinds });
}

/** One fill run's page, the `run` template with the run's id as its variable. */
export function runAddress(runId: string): string {
  return `/p/run?run=${encodeURIComponent(runId)}`;
}

/** A press that walks to an address: in the tab in front, or in a tab of its own (a control, command or middle press). */
export type OpenPage = (address: string, options?: { readonly newTab?: boolean }) => void;

/** A source location, drawn by the source template at the dedicated source address. */
export function sourceAddress(repository: string | undefined, path: string, line?: number): string {
  const query = new URLSearchParams();
  if (repository !== undefined) query.set('repo', repository);
  query.set('path', path);
  if (line !== undefined) query.set('line', String(line));
  return `/p/source?${query.toString()}${line === undefined ? '' : `#L${String(line)}`}`;
}

/** A retained source location carries both its snapshot and the range the evidence names. */
export function retainedSourceAddress(repository: string, path: string, line: number, end: number, evidenceTarget: string): string {
  const query = new URLSearchParams({ repo: repository, path, line: String(line), end: String(end), evidenceTarget });
  return `/p/source-evidence?${query.toString()}#L${String(line)}`;
}

/** One of the frame's own sections. */
export type FramePage = keyof typeof FRAME_PAGES;

/** One address of the app, as the page is composed from it. */
export interface AppAddress {
  readonly page: PageAddress;
  /** Whether the address is the product's home, whose entity the bootstrap names. */
  readonly home: boolean;
  /** The paths that name no page: the app says so instead of composing one. */
  readonly unknown: boolean;
  /** The frame's section the address names, when it names one. */
  readonly frame: FramePage | null;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The kind's product records, using the table declared by its catalogue template. */
export function kindRecordsAddress(id: string): string {
  return `${entityAddress(CATALOGUE_KIND, id)}?view=records`;
}

export function entityJournalAddress(kind: string, id: string, run?: string): string {
  const query = new URLSearchParams({ view: 'journal' });
  if (run !== undefined) query.set('run', run);
  return `${entityAddress(kind, id)}?${query}`;
}

/** An address read from the app's own path and query, with the base the app is served under taken away. */
export function parseAddress(pathname: string, search: string, base: string): AppAddress {
  const path = pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
  const query = new URLSearchParams(search);
  const params: Record<string, string> = {};
  for (const [key, value] of query) if (key !== 'lang' && key !== 'role') params[key] = value;
  const lang = query.get('lang') ?? undefined;
  const role = query.get('role') ?? undefined;
  const shared = { params, ...(lang === undefined ? {} : { lang }), ...(role === undefined ? {} : { role }) };
  if (path === '/src') return { page: { ...shared, template: 'source' }, home: false, unknown: false, frame: null };
  if (path === '' || path === '/') return { page: { ...shared, home: true }, home: true, unknown: false, frame: null };
  const entity = path.match(/^\/e\/([^/]+)\/([^/]+)\/?$/u);
  if (entity !== null) {
    const kind = decode(entity[1]!);
    const view = query.get('view');
    const entityView = view === 'journal' || (view === 'records' && kind === CATALOGUE_KIND) ? view : undefined;
    return { page: { ...shared, kind, id: decode(entity[2]!), ...(entityView === undefined ? {} : { view: entityView }) }, home: false, unknown: false, frame: null };
  }
  const template = path.match(/^\/p\/([^/]+)\/?$/u);
  if (template !== null) {
    const name = decode(template[1]!);
    // A search is shared as `?q=`, and the search template names its words `text`: a link in the other spelling searches
    // the same words instead of quietly answering nothing (madarch-64o5.83).
    if (name === 'search' && params['text'] === undefined && params['q'] !== undefined) params['text'] = params['q']!;
    // A section of the frame answers at its own name; any other name is a template the product's files hold.
    if (Object.hasOwn(FRAME_PAGES, name)) return { page: shared, home: false, unknown: false, frame: name as FramePage };
    return { page: { ...shared, template: name }, home: false, unknown: false, frame: null };
  }
  return { page: shared, home: false, unknown: true, frame: null };
}
