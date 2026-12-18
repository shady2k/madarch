import type { UnitToolAnswer } from '../fill/commands/types.js';
import { MANIFEST_KIND } from '../graphql/names.js';
import { byCodePoint } from '../model/order.js';
import { declaredKindFields, fileTextKind, type KindsManifest } from '../product/manifest/kinds.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import { evidenceSupportRoles } from '../graph/evidence-support.js';
import { gitBlobIdOf } from '../knowledge/product-pinned-source.js';
import type { GraphContract } from '../graph/contract.js';
import type { EntityValue, ReadContext } from '../graph/graphql-read.js';
import type { OuterTransaction } from '../history-types.js';
import type { PinnedTextReadAnswer } from '../knowledge/pinned-text-read.js';
import type { SharedReadInput } from './read-reference-argument.js';
import { ReadPage, readError } from './read-response.js';

function selectedKinds(kinds: readonly string[] | undefined, available: readonly string[]) {
  const selection = kinds === undefined ? available : [...new Set(kinds.filter(kind => available.includes(kind)))].sort(byCodePoint);
  const ignored = (kinds ?? []).flatMap((kind, index) => available.includes(kind) ? [] : [{
    path: `/kinds/${index}`,
    value: kind,
    suggestions: available.filter(name => name.toLowerCase().includes(kind.toLowerCase()) ||
      name.split('.').at(-1)?.startsWith(kind.split('.').at(-1)?.slice(0, 3) ?? '')).slice(0, 3),
  }]);
  return { selection, extra: ignored.length === 0 ? undefined : { ignored_arguments: ignored } };
}

export function sourceSelector(manifest: KindsManifest, kind: string): string | undefined {
  const declared = fileTextKind(manifest);
  if (declared?.name !== kind) return undefined;
  return declaredKindFields(declared, manifest).some(field => field.name === 'source') ? 'source:blob' : 'source';
}

export async function overview(
  manifest: KindsManifest, contract: GraphContract, args: SharedReadInput<'graph_overview'>, page: ReadPage,
  countKinds: (names: readonly string[], at: string) => Promise<Map<string, number>>,
) {
  const byName = new Map(contract.vertex.map(kind => [kind.name, kind]));
  const { selection, extra } = selectedKinds(args.kinds, [...byName.keys()].sort(byCodePoint));
  const counts = await countKinds(selection, page.at);
  const language = manifest.language ?? 'en';

  const names = args.kinds !== undefined || args.includeEmpty === true
    ? selection : selection.filter(name => (counts.get(name) ?? 0) > 0);
  const pieces = names.flatMap(name => {
    const count = counts.get(name) ?? 0;
    const kind = byName.get(name)!;
    const declaration = manifest.kinds.get(name);
    const label = declaration?.labels?.[language]?.one ?? declaration?.labels?.en?.one ?? name;
    const description = declaration?.descriptions?.[language] ?? declaration?.descriptions?.en ?? declaration?.purpose ?? '';
    const base = { kind: name, label, ...(args.kinds === undefined ? {} : { description }), count };
    const relations = args.kinds === undefined ? [] : [...contract.edge].sort((a, b) => byCodePoint(a.name, b.name)).flatMap(edge =>
      (['from', 'to'] as const).flatMap(side => {
        if (!edge[side].includes(name) && !edge[side].includes('any')) return [];
        return [{
          kind: edge.name, direction: side === 'from' ? 'out' : 'in',
          ends: edge[side === 'from' ? 'to' : 'from'], cardinality: edge.cardinality,
        }];
      }));
    const text = sourceSelector(manifest, name);
    const detail = args.kinds === undefined ? undefined : {
      key: kind.key,
      ...(text === undefined ? {} : { sourceText: text }),
      ...(kind.evidence === undefined ? {} : { evidence: kind.evidence }),
    };
    const header = { ...base, ...(detail === undefined ? {} : { detail }) };
    const append = (section: string, items: readonly unknown[]) => items.map(item => ({ header, section, item }));
    const describing = detail === undefined ? [] : [
      ...append('fields', [...kind.fields].sort((a, b) => byCodePoint(a.name, b.name)).map(field => ({
        name: field.name, type: field.type,
        nullable: field.nullable ?? false, ...(field.schema === undefined ? {} : { constraints: field.schema }),
        ...(field.valueType === undefined ? {} : { valueType: field.valueType }),
      }))),
      ...append('keyEdges', [...(kind.keyEdges ?? [])].sort((a, b) => byCodePoint(a.role, b.role)).map(role => {
        const edge = contract.edge.find(edge => edge.name === role.edge);
        return { ...role, ends: edge?.[role.direction === 'from' ? 'to' : 'from'] ?? [] };
      })),
      ...append('relationFields', [...new Set(relations.map(relation => relation.kind))].flatMap(edge =>
        [...(contract.edge.find(held => held.name === edge)?.fields ?? [])].sort((a, b) => byCodePoint(a.name, b.name))
          .map(field => ({ relation: edge, ...field })))),
    ];
    return [{ header, section: '', item: undefined }, ...append('relations', relations), ...describing];
  });

  return page.items(pieces.slice(page.position.offset), items => {
    const kinds = new Map<string, { kind: string; relations?: unknown[]; detail?: Record<string, unknown[]> }>();
    for (const { header, section, item } of items) {
      let held = kinds.get(header.kind);
      if (held === undefined) {
        held = { ...header, ...(header.detail === undefined ? {} : { relations: [], detail: { ...header.detail, fields: [], keyEdges: [], relationFields: [] } }) } as NonNullable<typeof held>;
        kinds.set(header.kind, held);
      }
      if (section === 'relations') held.relations?.push(item);
      else if (section !== '') held.detail?.[section]?.push(item);
    }
    return { kinds: [...kinds.values()], total: names.length };
  }, { group: row => row.header.kind, limit: args.limit ?? 12, extra, fixHint: 'Request the catalogue without kind details, or narrow kinds.' });
}

/** The immutable content entity the fill admitted for this exact content, named completely (key edges included). */
export interface EvidenceSupportRef {
  readonly kind: string;
  readonly key: Readonly<Record<string, unknown>>;
  readonly keyEdges?: Readonly<Record<string, { readonly uid: string }>>;
}

export interface EvidenceSourceRef {
  readonly kind: string;
  readonly key: Readonly<Record<string, string | number | boolean>>;
  readonly keyEdges?: Readonly<Record<string, EvidenceSourceRef>>;
}

/** The citation one pinned source read stands on: the immutable content entity, proven to be this file's bytes. */
export interface EvidenceSupport {
  readonly target: EvidenceSupportRef;
  /** Exact support-edge endpoint identity (`code.file`, etc.) for shared-blob disambiguation. */
  readonly source?: EvidenceSourceRef;
  /** The content digest the target's own key holds: what the citation says the bytes were. */
  readonly digest: string;
  /** The path inside the pinned repository the fill read the content at. */
  readonly path: string;
  /** The commit the pinned tree was verified at, when the adapter names one. */
  readonly commit?: string;
}

function scalarKey(raw: Readonly<Record<string, unknown>>): Readonly<Record<string, string | number | boolean>> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

async function entityReferenceOf(read: ReadContext, entity: EntityValue, depth = 0): Promise<EvidenceSourceRef | undefined> {
  if (depth >= 16) return undefined;
  const identities = await read.taskIdentities([entity]);
  const identity = identities[0];
  if (identity === undefined) return { kind: entity.kind, key: scalarKey(entity.key) };
  const parentEntries = Object.entries(identity.keyEdges ?? {});
  if (parentEntries.length === 0) return { kind: identity.kind, key: scalarKey(identity.key) };
  const keyEdges: Record<string, EvidenceSourceRef> = {};
  for (const [role, parentRef] of parentEntries) {
    const parent = await read.taskEntity({ uid: parentRef.uid });
    if (parent === undefined || typeof parent === 'string') return undefined;
    const resolved = await entityReferenceOf(read, parent, depth + 1);
    if (resolved === undefined) return undefined;
    keyEdges[role] = resolved;
  }
  return { kind: identity.kind, key: scalarKey(identity.key), keyEdges };
}

/** The locator one evidence attachment states, as the writer wrote it (`{index, relation, locator}`). */
function locatedPath(discriminator: string): string | undefined {
  try {
    const held = JSON.parse(discriminator) as { readonly locator?: { readonly path?: unknown } };
    return typeof held?.locator?.path === 'string' ? held.locator.path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The immutable content target one pinned source read stands on (ADR 0042 R3), proven rather than assumed.
 *
 * The file's own evidence names the content entity its fill admitted; this resolver accepts it only when the proof is
 * positive on all four coordinates the contract names: the repository and path are the ones the pinned tree answered,
 * the commit is the pin's own (never a locator's stale one), and the immutable content **is exactly the file's bytes**
 * — its Git object id equals the blob the graph names at that path. That last check is the one that cannot be fooled by
 * a producer's placeholder format: a repository inventory, a stable tree row, or another file's snapshot has another id.
 * The declared support relation (`evidence-support` → its `about` edge) must also hold for the file, so the citation is
 * one the reader opens at the source lines; `keyEdges` are returned in full so a kind that names a parent is cited, not
 * dropped.
 *
 * Zero or several distinct proven targets answer `undefined` (the caller answers `evidenceUnavailable`): a citation is
 * never manufactured, and a file whose fill cited only a placeholder still reads its text.
 */
export async function evidenceSupport(
  read: ReadContext, manifest: KindsManifest, file: EntityValue, pinned: { readonly path: string; readonly blob: string; readonly commit?: string },
  sourceRef?: EvidenceSourceRef,
): Promise<EvidenceSupport | undefined> {
  const roles = resolveFileText(manifest);
  const values = await read.taskFields(file, [roles.blob]);
  const held = values.find(({ field }) => field.name === roles.blob);
  if (held === undefined) return undefined;
  const support = evidenceSupportRoles(manifest.semanticBindings);
  let resolvedSource: EvidenceSourceRef | undefined = sourceRef;
  let resolvedSourceLookedUp = sourceRef !== undefined || support === undefined;
  const proven = new Map<string, EvidenceSupport>();
  // Every active opinion of the file's blob may carry the fill's citation; each is proven or dropped on its own.
  for (const assertion of held.candidates) {
    for (const attachment of assertion.evidenceAttachments) {
      const path = locatedPath(attachment.locator);
      if (path !== undefined && path !== pinned.path) continue;
      const target = await read.taskEntity({ uid: attachment.targetUid });
      if (target === undefined || typeof target === 'string') continue;
      const declared = manifest.kinds.get(target.kind)?.evidence;
      if (declared?.immutable !== true || declared.digestField === undefined || declared.contentField === undefined) continue;
      if (support !== undefined && (target.kind !== support.kind || !await relatesToFile(read, target, file, support))) continue;
      const content = await read.taskImmutableContent(target, declared.contentField);
      if (content === undefined) continue;
      // The positive proof: the immutable content is the file's own bytes at the verified blob.
      if (gitBlobIdOf(content) !== pinned.blob) continue;
      const [identity] = await read.taskIdentities([target]);
      const digest = identity?.key[declared.digestField];
      if (identity === undefined || typeof digest !== 'string') continue;
      if (!resolvedSourceLookedUp) {
        resolvedSource = await entityReferenceOf(read, file);
        resolvedSourceLookedUp = true;
      }
      proven.set(target.uid, {
        target: identity,
        ...(resolvedSource === undefined ? {} : { source: resolvedSource }),
        digest, path: pinned.path,
        ...(pinned.commit === undefined ? {} : { commit: pinned.commit }),
      });
    }
  }
  return proven.size === 1 ? [...proven.values()][0] : undefined;
}

/** Whether the declared support relation places this content entity at this file, in the read's snapshot. */
async function relatesToFile(
  read: ReadContext, target: EntityValue, file: EntityValue,
  support: { readonly edgeKind: string; readonly direction: 'from' | 'to' },
): Promise<boolean> {
  const [links] = await read.taskLinkBatch([{ nodeId: target.nodeId, side: support.direction, kinds: [support.edgeKind], limit: 16 }]);
  return (links ?? []).some(link => link.other.uid === file.uid);
}

function clip(text: string): string {
  return Array.from(text.slice(0, 482)).slice(0, 240).join('');
}

function preview(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const shown = clip(value);
  return shown.length === value.length ? value : { preview: shown, truncated: true };
}

export interface SourceTextPort {
  (ask: {
    readonly transaction: OuterTransaction;
    readonly manifest: KindsManifest;
    readonly needle: string;
    readonly limit: number;
    /** The caller's kind selection: the index holds the file kind's text and nothing else. */
    readonly kinds: readonly string[];
  }): Promise<PinnedTextReadAnswer>;
}

/** The most rows one search reads from either source: the bound on the work, not only on the answer. */
const SEARCH_SQL_BOUND = 2_000;

/** A source match's rank: an exact path first, a prefix next, the file's own body last (ADR 0042, search ordering). */
function sourceRank(query: string, path: string): number {
  const needle = query.toLowerCase();
  const held = path.toLowerCase();
  if (held === needle) return 0;
  if (held.startsWith(needle)) return 1;
  return 4;
}

/** One row of the union: its rank, the order's own keys, and the row a page shows. */
export interface SearchUnionRow {
  readonly rank: number;
  readonly kind: string;
  readonly uid: string;
  readonly row: unknown;
  readonly path?: string;
  readonly filePriority?: number;
}

export interface SearchUnionInput {
  /** The graph's rows in its own order, one per entity, already rendered. */
  readonly graph: readonly SearchUnionRow[];
  /** The graph's count before its page (the contract's `total` for the graph side). */
  readonly graphTotal: number;
  /** The source's answer, when the caller's kinds reach it; undefined when the host has no index wired. */
  readonly text?: PinnedTextReadAnswer;
  readonly query: string;
  readonly fileKind: string;
  readonly fileSelector: string;
}

export interface SearchUnionResult {
  /** The whole union in the contract's order, before any page: a page is a slice of this. */
  readonly rows: readonly SearchUnionRow[];
  readonly total: number;
  readonly coverage: { readonly graph: 'complete' | 'partial'; readonly sourceText: 'complete' | 'partial' | 'unavailable'; readonly excludedReasons: readonly string[] };
}

/**
 * The union of the graph's rows and the pinned index's matches (ADR 0042, "Read gate"): one row per UID, the better
 * match kept — the graph's provenance wins a tie — and one order over both. `total` counts the union before any page.
 *
 * The union is exact only when both sources answered every row within the read bound. A source that cannot be covered
 * inside that bound is not merged at all (its truncated rows would land anywhere in the order): the graph's own, exact
 * results stand, and the answer says the text search could not be covered rather than presenting an inexact count.
 */
export function searchUnion(input: SearchUnionInput): SearchUnionResult {
  const rows = new Map<string, SearchUnionRow>();
  for (const row of input.graph) rows.set(row.uid, row);
  const text = input.text;
  const sourced = text !== undefined && text.coverage !== 'unavailable';
  const covered = sourced && input.graphTotal <= input.graph.length && text.total <= text.matches.length;
  if (!sourced) {
    return {
      rows: [...rows.values()].sort(byRow),
      total: input.graphTotal,
      coverage: {
        graph: input.graphTotal <= input.graph.length ? 'complete' : 'partial',
        sourceText: 'unavailable',
        excludedReasons: text === undefined ? ['PINNED_TEXT_INDEX_UNAVAILABLE'] : text.excludedReasons,
      },
    };
  }
  if (!covered) {
    // The bound could not cover the source: keep the graph's exact results and state that the text was not searched.
    return {
      rows: [...rows.values()].sort(byRow),
      total: input.graphTotal,
      coverage: {
        graph: input.graphTotal <= input.graph.length ? 'complete' : 'partial',
        sourceText: 'unavailable',
        excludedReasons: [...new Set([...text.excludedReasons, 'PINNED_TEXT_QUERY_UNINDEXABLE'])].sort(byCodePoint),
      },
    };
  }
  for (const match of text.matches) {
    const rank = sourceRank(input.query, match.path);
    const held = rows.get(match.uid);
    if (held !== undefined && held.rank <= rank) continue;
    rows.set(match.uid, {
      rank, kind: input.fileKind, uid: match.uid, path: match.path, filePriority: 0,
      row: {
        ref: { uid: match.uid }, kind: input.fileKind, label: clip(match.path),
        match: { field: input.fileSelector, preview: match.preview, lineStart: match.lineStart, lineEnd: match.lineEnd },
      },
    });
  }
  return {
    rows: [...rows.values()].sort(byRow),
    total: rows.size,
    coverage: {
      graph: 'complete',
      sourceText: text.coverage,
      excludedReasons: text.excludedReasons,
    },
  };
}

function byRow(left: SearchUnionRow, right: SearchUnionRow): number {
  const depth = (path: string | undefined) => path === undefined ? 0 : path.split('/').length - 1;
  return left.rank - right.rank || (left.filePriority ?? 1) - (right.filePriority ?? 1) ||
    depth(left.path) - depth(right.path) || byCodePoint(left.path ?? '', right.path ?? '') ||
    byCodePoint(left.kind, right.kind) || byCodePoint(left.uid, right.uid);
}

export async function search(
  read: ReadContext, manifest: KindsManifest, contract: GraphContract, args: SharedReadInput<'search_entities'>, page: ReadPage,
  sourceText?: SourceTextPort, transaction?: OuterTransaction,
) {
  const names = contract.vertex.map(kind => kind.name).filter(name => !args.declaredOnly || manifest.kinds.has(name));
  const catalogueRequested = args.includeCatalogue && args.mode !== 'paths';
  const includeCatalogue = catalogueRequested && (args.kinds === undefined || args.kinds.includes('catalogue'));
  const { selection: selected, extra } = selectedKinds(args.kinds, (catalogueRequested ? [...names, 'catalogue'] : names).sort(byCodePoint));
  const selection = selected.filter(name => name !== 'catalogue' && (!includeCatalogue || name !== MANIFEST_KIND));
  const limit = args.limit ?? 10;
  const { offset } = page.position;
  // The page's last needed row is read from both sources; the bound limits the statements' own work.
  if (offset + limit + 1 > SEARCH_SQL_BOUND) {
    return page.failure(readError('CURSOR_INVALID', 'This page lies beyond the window one search reads.',
      'Narrow the query instead of paging deeper than the search reads.', '/cursor'));
  }
  const fileKind = resolveFileText(manifest).kind;
  // The caller's kinds reach the index as they reach the graph: a search of other kinds has no file text to look at.
  const pathOnly = args.mode === 'paths';
  // An empty phrase is a listing: it names no text to find, so only the graph's names answer it (ALX-3803).
  const listing = (args.query ?? '') === '';
  const sourceApplicable = !pathOnly && !listing && selection.includes(fileKind);
  // The page argument keeps the graph's statement to the kinds that hold records, as a sparse catalogue's search must.
  const found = await read.developmentMatches(args.query ?? '', pathOnly ? selection.filter(kind => kind === fileKind) : selection,
    SEARCH_SQL_BOUND, { offset: 0, ...(pathOnly ? { pathOnly: true, pathSuffix: args.pathSuffix } : {}) });
  const catalogue = includeCatalogue ? await read.developmentCatalogueMatches(args.query ?? '') : [];
  const graphTotal = (found[0]?.total ?? 0) + catalogue.length;
  const text = pathOnly
    ? { coverage: 'unavailable' as const, excludedReasons: ['PINNED_TEXT_NOT_REQUESTED'], total: 0, matches: [] }
    : listing
      ? { coverage: 'unavailable' as const, excludedReasons: ['NO_PHRASE_TO_SEARCH'], total: 0, matches: [] }
      : sourceText === undefined || transaction === undefined
        ? undefined
        : sourceApplicable
          ? await sourceText({ transaction, manifest, needle: args.query!, limit: SEARCH_SQL_BOUND, kinds: selection })
          : { coverage: 'complete' as const, excludedReasons: [], total: 0, matches: [] };
  const graphRows = found.map((hit): SearchUnionRow => ({
    rank: hit.rank ?? 4, kind: hit.node.kind, uid: hit.node.uid,
    ...(hit.path === undefined ? {} : { path: hit.path }),
    ...(hit.filePriority === undefined ? {} : { filePriority: hit.filePriority }),
    row: {
      ref: { uid: hit.node.uid }, kind: hit.node.kind, label: clip(hit.path ?? hit.label),
      // The path is already in label. Keep provenance without duplicating the string.
      match: { field: hit.match.field, ...(hit.path === undefined ? { preview: hit.match.value, lineStart: hit.line, lineEnd: hit.line } : {}),
        assertionUid: hit.matchAssertion },
    },
  }));
  for (const hit of catalogue) {
    graphRows.push({
      rank: hit.rank, uid: hit.uid, kind: 'catalogue',
      row: { ref: { uid: hit.uid }, kind: 'catalogue', label: clip(hit.label), match: { field: hit.rank === 3 ? 'definition' : 'label', preview: clip(hit.preview) } },
    });
  }
  const union = searchUnion({
    graph: graphRows, graphTotal, text, query: args.query ?? '',
    fileKind, fileSelector: sourceSelector(manifest, fileKind) ?? 'source',
  });
  const kinds = new Map(read.published.kinds.map(kind => [kind.name, kind]));
  const counts = new Map<string, number>();
  if (args.declaredOnly && union.total === union.rows.length) {
    for (const row of union.rows) counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
  }
  function render(page: ReadPage): UnitToolAnswer {
    const { offset } = page.position;
    const pageRows = union.rows.slice(offset, offset + limit);
    // A page the read bound could not reach is refused rather than answered from the rows the bound happened to keep:
    // only the graph can leave rows unread here, and its own count says so.
    if (union.coverage.graph === 'partial' && offset + limit > union.rows.length) {
      return page.failure(readError('CURSOR_INVALID', 'This page lies beyond the window one search reads.',
        'Narrow the query instead of paging deeper than the search reads.', '/cursor'));
    }
    return page.items(pageRows, result => ({
      hits: result.map(row => row.row),
      textFields: Object.fromEntries([...new Set(result.map(row => row.kind))].map(kind => {
        const selector = sourceSelector(manifest, kind);
        const fields = kinds.get(kind)?.fields.filter(field => field.type === 'text').map(field => field.name) ?? [];
        if (selector !== undefined) fields.push(selector);
        return [kind, fields.sort(byCodePoint)];
      })),
      total: union.total, coverage: union.coverage,
      ...(counts.size === 0 ? {} : { kindCounts: Object.fromEntries(counts) }),
    }), {
      next: union.rows.length > offset + limit,
      extra,
      fixHint: 'Use a narrower search or look up the entity by UID.',
    });
  }
  const answer = render(page);
  return answer;
}

export function targetError(result: 'invalid' | 'unknown' | 'ambiguous' | undefined, path: string) {
  if (result === 'invalid') return readError('INVALID_ARGUMENT', 'The reference is missing part of its declared identity.', 'Use the entity UID or the complete scalar key and all declared key edges.', path);
  if (result === 'unknown') return readError('UNKNOWN_KIND', 'That kind is not declared.', 'Use madarch graph schema to find a declared kind.', path);
  if (result === 'ambiguous') return readError('AMBIGUOUS_TARGET', 'More than one visible entity matches the reference.', 'Use madarch graph search and select a UID.', path);
  return readError('TARGET_UNAVAILABLE', 'The target is unavailable in this view.', 'Use madarch graph search to find a visible active UID.', path);
}

export function textFields(values: Awaited<ReturnType<ReadContext['taskFields']>>, manifest: KindsManifest, kind: string) {
  const source = sourceSelector(manifest, kind);
  return [
    ...values.filter(({ field }) => field.type === 'text').map(({ field, selected, contested }) => ({
      field: field.name, source: 'graph' as const,
      lines: !contested && typeof selected?.value === 'string' ? countLines(selected.value) : undefined,
      citeable: false,
    })),
    // A pinned source is not judged here: whether a read can cite it is decided when the text is read.
    ...(source === undefined ? [] : [{ field: source, source: 'pinned' as const, lines: undefined }]),
  ];
}

function countLines(text: string): number {
  let lines = 1;
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) lines += 1;
  return lines;
}

export async function entities(read: ReadContext, manifest: KindsManifest, args: SharedReadInput<'get_entities'>, page: ReadPage) {
  const include = args.include ?? ['fields', 'edges'];
  const resolved = await Promise.all(args.targets.map(target => read.taskEntity(target)));
  if (resolved.every(entity => entity === undefined || typeof entity === 'string')) {
    const missing = resolved.map((entity, index) => targetError(entity, `/targets/${index}`));
    return page.failure(missing[0]!, missing.map((error, index) => ({ section: `targets/${index}`, code: error.code })));
  }
  const active = resolved.flatMap((entity, index) =>
    entity === undefined || typeof entity === 'string' || index < page.position.offset ? [] : [{ entity, index }]);
  const [identities, details] = await Promise.all([
    read.taskIdentities(active.map(({ entity }) => entity)),
    Promise.all(active.map(async ({ entity, index }) => {
      const [label, values] = await Promise.all([read.taskLabel(entity), read.taskFields(entity)]);
      return { entity, index, label: clip(label), values };
    })),
  ]);
  const sections = ['header', 'textFields', 'fields', 'edges', 'backlinks', 'opinions', 'evidence'] as const;
  const linkWindow = 64;
  const windows = active.flatMap(({ entity, index }) => (['edges', 'backlinks'] as const).flatMap(section => {
    const position = sections.indexOf(section);
    if (!include.includes(section) || (index === page.position.offset && position < (page.position.section ?? 0))) return [];
    return [{ index, section, nodeId: entity.nodeId, side: section === 'edges' ? 'from' as const : 'to' as const,
      limit: linkWindow + 1,
      after: index === page.position.offset && position === page.position.section ? page.position.link : undefined }];
  }));
  const linkBatches = await read.taskLinkBatch(windows);
  const links = new Map(windows.map(({ index, section }, batch) => [`${index}:${section}`, linkBatches[batch]!]));
  const detailsByIndex = new Map(details.map(({ entity, index, label, values }, slot) => [index, {
    entity, values, header: { index, ref: { uid: entity.uid }, identity: identities[slot]!, label },
  }]));
  type Header = NonNullable<ReturnType<typeof detailsByIndex.get>>['header'];
  type Position = ReadPage['position'];
  type Row = { index: number; next: Position } & (
    { error: ReturnType<typeof targetError> } |
    { header: Header; section: typeof sections[number]; item: unknown });
  const rows: Row[] = [];
  let more = false;
  targets: for (let index = page.position.offset; index < resolved.length; index += 1) {
    const held = detailsByIndex.get(index);
    if (held === undefined) {
      const entity = resolved[index];
      rows.push({ index, error: targetError(typeof entity === 'string' ? entity : undefined, `/targets/${index}`), next: { offset: index + 1 } });
      continue;
    }
    const { entity, header, values } = held;
    const firstSection = index === page.position.offset ? page.position.section ?? 0 : 0;
    const opinions = () => values.flatMap(({ field, candidates, contested, selected }) =>
      [...candidates].sort((a, b) => byCodePoint(a.id, b.id)).map(row => ({
        field: field.name, row, selected: !contested && selected?.id === row.id,
      })));
    for (let part = firstSection; part < sections.length; part += 1) {
      const section = sections[part]!;
      const start = index === page.position.offset && part === firstSection ? page.position.item ?? 0 : 0;
      if (section === 'edges' || section === 'backlinks') {
        const batch = links.get(`${index}:${section}`) ?? [];
        for (const { other, ...link } of batch.slice(0, linkWindow)) {
          rows.push({ index, header, section, item: { ...link, other: { uid: other.uid } },
            next: { offset: index, section: part, link: { kind: link.kind, uid: link.uid } } });
        }
        if (batch.length > linkWindow) {
          more = true;
          break targets;
        }
        continue;
      }
      if (section === 'evidence') {
        if (!include.includes(section)) continue;
        const remaining = opinions().slice(start);
        const skip = index === page.position.offset && part === firstSection ? page.position.column ?? 0 : 0;
        const batch = await read.taskEvidenceWindow(remaining.map(({ row }) => row), skip, linkWindow + 1);
        let assertion = 0;
        let inAssertion = skip;
        for (const { index: assertionIndex, item } of batch.slice(0, linkWindow)) {
          if (assertion !== assertionIndex) {
            assertion = assertionIndex;
            inAssertion = 0;
          }
          const { field, row } = remaining[assertionIndex]!;
          rows.push({ index, header, section, item: { field, assertionUid: row.id, producer: { uid: row.source }, ...item },
            next: { offset: index, section: part, item: start + assertionIndex, column: ++inAssertion } });
        }
        if (batch.length > linkWindow) {
          more = true;
          break targets;
        }
        continue;
      }
      let items: readonly unknown[];
      switch (section) {
        case 'header': items = [undefined]; break;
        case 'textFields': items = textFields(values, manifest, entity.kind); break;
        case 'fields': items = !include.includes(section) ? [] : values.map(({ field, selected, contested }) => ({
          field: field.name,
          ...(contested ? { state: 'disputed' } : selected === null ? { state: 'unset' } : { state: 'resolved', value: preview(selected.value) }),
        })); break;
        case 'opinions': items = !include.includes(section) ? [] : opinions().map(({ field, row, selected }) => ({
          field, assertionUid: row.id, producer: { uid: row.source }, selected, value: preview(row.value), language: row.language,
        })); break;

      }
      for (let item = start; item < items.length; item += 1) {
        rows.push({ index, header, section, item: items[item], next: { offset: index, section: part, item: item + 1 } });
      }
    }
  }
  return page.items(rows, rows => {
    const entities = new Map<number, Record<string, unknown>>();
    const missing = [];
    for (const row of rows) {
      if ('error' in row) { missing.push({ index: row.index, error: row.error }); continue; }
      let held = entities.get(row.index);
      if (held === undefined) {
        held = { ...row.header, textFields: [], ...Object.fromEntries(include.map(section => [section, []])) };
        entities.set(row.index, held);
      }
      if (row.section !== 'header') (held[row.section] as unknown[]).push(row.item);
    }
    return { entities: [...entities.values()], missing };
  }, { next: more, positionOf: row => row.next, fixHint: 'Request one UID with a narrower include list, or use madarch graph text for a long field.' });
}

export function graphText(read: ReadContext, entity: EntityValue, field: string) {
  return read.taskFields(entity, [field]).then(fields => fields.find(held => held.field.type === 'text'));
}
