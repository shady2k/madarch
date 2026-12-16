/**
 * The page's title and where it stands (decision 0036, section 7): the frame page or the kind the page belongs to, then
 * the path to the page, then its own name. The kind wears the catalogue's word for it in the reader's language; the
 * graph's own name for the kind is never shown.
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { CATALOGUE_KIND, titleIn, valueAt, type PageComposition } from '../../../../src/page-contract/index.js';
import { Badge } from './ui/badge.js';
import { facetForGroup } from './ui/facets.js';
import { PageBreadcrumb, type TrailCrumb } from './ui/breadcrumb.js';
import { PageActionsMount } from './ui/page-actions.js';
import { PageHeader, PageHeadline, PageHeading, PageTitle, TextLink } from './ui/typography.js';
import { follow } from './relations.js';
import { entityAddress, kindRecordsAddress, PAGE_ADDRESSES } from '../address.js';
import { MetadataLine } from './ui/metadata-line.js';
import { Provenance, provenanceParts } from './provenance.js';
import { entityHref, qualifiedLabel } from './connection.js';
import { formatValue, localized } from './format.js';
import type { SectionContext } from './types.js';

interface TrailParams {
  readonly repository?: unknown;
  readonly path?: unknown;
}

interface Trail {
  readonly repository: string;
  readonly path: string;
}

export function HeaderSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const params = context.section.params;
  const titlePath = typeof params['titlePath'] === 'string' ? params['titlePath'] : 'label';
  const fallbackTitlePath = typeof params['fallbackTitlePath'] === 'string' ? params['fallbackTitlePath'] : undefined;
  const kindPath = typeof params['kindPath'] === 'string' ? params['kindPath'] : undefined;
  const provenancePath = typeof params['provenancePath'] === 'string' ? params['provenancePath'] : undefined;
  // The home page names the product itself: its files' name, which the top bar shows, not the home entity's page title.
  const productTitle = params['productTitle'] === true ? context.product ?? context.navigation?.product ?? undefined : undefined;
  const kind = kindPath === undefined ? undefined : textOf(valueAt(context.data, kindPath));
  const chain = chainOf(params['chainPath'], context);
  const repositoryKind = params['provenanceRepositoryKind'];
  const trailItems = typeof params['chainPath'] === 'string' ? valueAt(context.data, params['chainPath']) : undefined;
  const repositories = typeof repositoryKind === 'string' && Array.isArray(trailItems)
    ? trailItems.filter(item => valueAt(item, 'kind') === repositoryKind) : [];
  const repository = repositories.length === 1 ? textOf(valueAt(repositories[0], 'label')) : undefined;
  const provenance = provenancePath === undefined ? [] : provenanceParts(valueAt(context.data, provenancePath), context.base, t, repository);
  const declared = params['metadata-line'];
  const metadata = (Array.isArray(declared) ? declared : []).flatMap((item: Record<string, unknown>) => {
    const label = localized(item['label'], context.language);
    const held = typeof item['path'] === 'string' ? valueAt(context.data, item['path']) : undefined;
    const words = item['values'];
    const mapped = held != null && typeof words === 'object' && words !== null
      ? localized((words as Record<string, unknown>)[String(held)], context.language) : undefined;
    const target = typeof item['entityPath'] === 'string' ? valueAt(context.data, item['entityPath']) : undefined;
    const formatted = item['qualifyByTrail'] === true && typeof target === 'object' && target !== null
      ? qualifiedLabel(target as Record<string, unknown>) : mapped ?? formatValue(held, item['format'] === 'number' ? 'number' : 'text', context.language);
    if (label === undefined || formatted === '') return [];
    const address = typeof target === 'object' && target !== null ? entityHref(target as Record<string, unknown>) : undefined;
    const href = address === undefined ? undefined : context.base + address;
    const value = href !== undefined ? <TextLink href={href} {...follow(context.open, href)}>{formatted}</TextLink>
      : item['format'] === 'badge' ? <Badge>{formatted}</Badge> : formatted;
    return [{ label, value }];
  });
  const trail = trailOf(params['trail'], context.data);
  // A code page is its file: the label is the whole path, so the title is the name and the path stands muted under it.
  const path = trail === null ? '' : trail.path;
  const name = lastSegment(path);
  const title = productTitle
    ?? name
    ?? textOf(valueAt(context.data, titlePath))
    ?? (fallbackTitlePath === undefined ? undefined : textOf(valueAt(context.data, fallbackTitlePath)))
    ?? titleIn(context.section.title, context.language)
    ?? '';
  const heading = <PageTitle data-testid="page-title">{title}</PageTitle>;
  return (
    <PageHeader data-testid="page-header">
      <PageBreadcrumb label={t('knowledge.breadcrumb')} items={crumbsOf(context, t('navigation.catalogue'), title, kind, trail, chain)} />
      {/* The title and the kind's badge stand on one baseline, one line (ALX-3062); the source line follows under both. */}
      <PageHeadline>
        {/* The trail already names the folders and the title the file: the path is not printed a second time (madarch-64o5.83). */}
        {path === '' || trail !== null ? heading : <PageHeading path={path}>{heading}</PageHeading>}
        {kind === undefined || kind === CATALOGUE_KIND ? null : (() => {
          const held = context.navigation?.kinds.find((one) => one.kind === kind);
          const facet = facetForGroup(held?.group ?? held?.purpose);
          return <Badge variant={facet ?? 'outline'} data-testid="page-kind">{kindWord(kind, context)}</Badge>;
        })()}
        {/* A section's own action for this line (the catalogue's way into choosing kinds) stands at its end (ALX-3088). */}
        <PageActionsMount />
      </PageHeadline>
      <MetadataLine items={metadata}>
        {provenance.length === 0 ? null : <Provenance parts={provenance} context={context} />}
      </MetadataLine>
    </PageHeader>
  );
}

/** The catalogue's word for a kind in the reader's language, from the frame's one navigation read. */
export function kindWord(kind: string, context: SectionContext): string {
  const held = context.navigation?.kinds.find((one) => one.kind === kind);
  return held === undefined ? kind : held.one;
}

/** A link into the app's own addresses: the base it is served under, and the press that walks without a page load. */
function linkTo(context: SectionContext, address: string, label: string): TrailCrumb {
  const href = context.base + address;
  return { label, href, ...follow(context.open, href) };
}

/**
 * The page's trail (the owner's frame decision, restore-9): a frame page or a template page stands by its own name; a
 * kind's catalogue page is «Catalogue / kind»; every other entity is its kind's plural, linked to the kind's page, then
 * the repository and folders it lies in, then its own name. A page that stands directly in the product — the entity
 * catalogue, which is no entity's page — walks to it first: «product / the page» (ALX-3088).
 */
function crumbsOf(context: SectionContext, catalogue: string, title: string, kind: string | undefined, trail: Trail | null, chain: TrailCrumb[]): TrailCrumb[] {
  if (context.pageName !== null) {
    const here: TrailCrumb = { label: context.pageName };
    if (context.section.params['productCrumb'] !== true) return [here];
    const product = context.product ?? context.navigation?.product;
    if (product === null || product === undefined || product === '') return [here];
    return [linkTo(context, '/', product), here];
  }
  if (kind === CATALOGUE_KIND) return withTitle([linkTo(context, PAGE_ADDRESSES.catalogue, catalogue)], title);
  if (kind === undefined) {
    if (chain.length > 0) return withTitle(chain, title);
    return trail === null ? [{ label: title }] : trailCrumbs(trail);
  }
  const held = context.navigation?.kinds.find((one) => one.kind === kind);
  const address = held === undefined || held.entryId === null ? PAGE_ADDRESSES.catalogue : kindRecordsAddress(held.entryId);
  const head = linkTo(context, address, held?.many ?? kindWord(kind, context));
  // A page whose graph answers its containers walks them, each a link; a code page walks its folder trail (madarch-64o5.134).
  if (chain.length > 0) return withTitle([head, ...chain], title);
  return trail === null ? withTitle([linkTo(context, PAGE_ADDRESSES.catalogue, catalogue), head], title) : trailCrumbs(trail, head);
}

/**
 * The trail with the page's own name last: the stops before it name where the page stands, and one place is one stop.
 * The title states the page itself, so a stop of the same word is what the title already says — the repository of a
 * database named after it stands in that page's summary, not twice in its trail (ALX-2621, finding 3).
 */
function withTitle(stops: readonly TrailCrumb[], title: string): TrailCrumb[] {
  return [...uniqueStops(stops, title), { label: title }];
}

/**
 * A trail never names one place twice: one address is one page, and two stops of one word are one place, because the
 * reader cannot tell two same-named stops apart — a database is named after its repository, and a table's trail once
 * read «madarch-checkout / madarch-checkout». The nearer stop states the place, so the walk up keeps its nearest
 * container (ALX-2621, finding 3).
 */
function uniqueStops(stops: readonly TrailCrumb[], title?: string): TrailCrumb[] {
  const words = new Set<string>(title === undefined ? [] : [title]);
  const addresses = new Set<string>();
  const kept: TrailCrumb[] = [];
  for (let at = stops.length - 1; at >= 0; at -= 1) {
    const stop = stops[at]!;
    if (words.has(stop.label)) continue;
    if (stop.href !== undefined) {
      if (addresses.has(stop.href)) continue;
      addresses.add(stop.href);
    }
    words.add(stop.label);
    kept.unshift(stop);
  }
  return kept;
}

/** The containers the graph answered for the page, each a link: the template's `chainPath` names the list it reads. */
function chainOf(path: unknown, context: SectionContext): TrailCrumb[] {
  if (typeof path !== 'string') return [];
  const held = valueAt(context.data, path);
  if (!Array.isArray(held)) return [];
  return held.flatMap((one) => {
    if (typeof one !== 'object' || one === null) return [];
    const crumb = one as Record<string, unknown>;
    const id = typeof crumb['id'] === 'string' ? crumb['id'] : undefined;
    const kind = typeof crumb['kind'] === 'string' ? crumb['kind'] : undefined;
    if (id === undefined || kind === undefined) return [];
    const label = typeof crumb['label'] === 'string' ? crumb['label'] : kind;
    return [linkTo(context, entityAddress(kind, id), label)];
  });
}

/**
 * The repository and the folders a code entity lies in, the last folder as the page's own tail: the trail ends where the
 * entity stands, never at the entity's name, which the title already states.
 */
function trailCrumbs(trail: Trail, head?: TrailCrumb): TrailCrumb[] {
  const folders = foldersOf(trail.path);
  const parent = folders.at(-1);
  // The repository is not named twice: a checkout whose files stand under a folder of its own name reads once.
  const parts = [trail.repository, ...folders.slice(0, -1)].filter((part, at, all) => at === 0 || part !== all[at - 1]);
  const middle = parts.join(' / ');
  const body: TrailCrumb[] = parent === undefined
    ? [{ label: trail.repository }]
    : middle === '' ? [{ label: parent }] : [{ label: middle }, { label: parent }];
  return head === undefined ? body : [head, ...body];
}

/** The repository and the folders a code entity lies in: the trail the template named, less the page's own path. */
function trailOf(trail: unknown, data: unknown): Trail | null {
  if (typeof trail !== 'object' || trail === null) return null;
  const held = trail as TrailParams;
  const repository = typeof held.repository === 'string' ? valueAt(data, held.repository) : undefined;
  const path = typeof held.path === 'string' ? valueAt(data, held.path) : undefined;
  if (typeof repository !== 'string' || repository === '') return null;
  return { repository, path: typeof path === 'string' ? path : '' };
}

/**
 * The name a page's header gives it, or null when the template has no header or the header names the product: the tab
 * bar and the browser's own title take it, so the page is read by the name its reader sees above it.
 *
 * A template that draws no header names its page through the section that holds it instead: a section that states
 * `titleVariable` names the page variable carrying the name it shows, and the name's last segment is the page's — the
 * retained citation of a file is the file's own name in the tab, as a code page's title reads (ALX-3119).
 */
export function pageTitleOf(
  composition: PageComposition,
  data: Readonly<Record<string, unknown>>,
  language: string,
  variables: Readonly<Record<string, unknown>> = {},
): string | null {
  const header = composition.sections.find((one) => one.component === 'header');
  if (header === undefined) return variableTitleOf(composition, variables);
  const params = header.params;
  // A page that names the product itself (the home) is named by the product in the frame's own words.
  if (params['productTitle'] === true) return null;
  const titlePath = typeof params['titlePath'] === 'string' ? params['titlePath'] : 'label';
  const fallbackTitlePath = typeof params['fallbackTitlePath'] === 'string' ? params['fallbackTitlePath'] : undefined;
  const held = data[header.id];
  const trail = trailOf(params['trail'], held);
  const title = (trail === null ? undefined : lastSegment(trail.path))
    ?? textOf(valueAt(held, titlePath))
    ?? (fallbackTitlePath === undefined ? undefined : textOf(valueAt(held, fallbackTitlePath)))
    ?? titleIn(header.title, language)
    ?? '';
  return title === '' ? null : title;
}

/**
 * The name a page's own section gives it when the template draws no header (`titleVariable`): the page variable the
 * section names, read the way a file's title reads it. A page whose template names no such section keeps the frame's word
 * for the address it holds, so nothing is renamed that never named itself.
 */
function variableTitleOf(composition: PageComposition, variables: Readonly<Record<string, unknown>>): string | null {
  const named = composition.sections.find((one) => typeof one.params['titleVariable'] === 'string');
  if (named === undefined) return null;
  const held = variables[named.params['titleVariable'] as string];
  const title = (typeof held === 'string' ? lastSegment(held) : undefined) ?? '';
  return title === '' ? null : title;
}

function foldersOf(path: string): string[] {
  return path.split('/').filter((one) => one !== '').slice(0, -1);
}

/** The file a path names: its last segment, or nothing where the path is empty. */
function lastSegment(path: string): string | undefined {
  return path.split('/').filter((one) => one !== '').at(-1);
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}
