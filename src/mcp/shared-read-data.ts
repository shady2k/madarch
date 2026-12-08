import { fieldNameOf, kindTypeNameOf, typeNameOf } from '../graphql/names.js';
import { byCodePoint } from '../model/order.js';
import { declaredKindFields, fileTextKind, type KindsManifest } from '../product/manifest/kinds.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import { sha256Hex } from '../graph/digest.js';
import { Buffer } from 'node:buffer';
import type { GraphContract } from '../graph/contract.js';
import type { EntityValue, ReadContext } from '../graph/graphql-read.js';
import type { SharedReadInput } from './read-arguments.js';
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

  const pieces = selection.flatMap(name => {
    const kind = byName.get(name)!;
    const declaration = manifest.kinds.get(name);
    const label = declaration?.labels?.[language]?.one ?? declaration?.labels?.en?.one ?? name;
    const description = declaration?.descriptions?.[language] ?? declaration?.descriptions?.en ?? declaration?.purpose ?? '';
    const base = { kind: name, label, description, count: counts.get(name) ?? 0 };
    const relations = [...contract.edge].sort((a, b) => byCodePoint(a.name, b.name)).flatMap(edge =>
      (['from', 'to'] as const).flatMap(side => {
        if (!edge[side].includes(name) && !edge[side].includes('any')) return [];
        return [{
          kind: edge.name, direction: side === 'from' ? 'out' : 'in',
          ends: edge[side === 'from' ? 'to' : 'from'], cardinality: edge.cardinality,
          ...(args.kinds === undefined ? {} : { graphqlField: side === 'from' ? fieldNameOf(edge.name) : `${fieldNameOf(edge.name)}Of` }),
        }];
      }));
    const text = sourceSelector(manifest, name);
    const detail = args.kinds === undefined ? undefined : {
      key: kind.key, graphqlType: kindTypeNameOf(name), listRoot: `all${typeNameOf(name)}`,
      ...(text === undefined ? {} : { sourceText: text }),
      ...(kind.evidence === undefined ? {} : { evidence: kind.evidence }),
    };
    const header = { ...base, ...(detail === undefined ? {} : { detail }) };
    const append = (section: string, items: readonly unknown[]) => items.map(item => ({ header, section, item }));
    const describing = detail === undefined ? [] : [
      ...append('fields', [...kind.fields].sort((a, b) => byCodePoint(a.name, b.name)).map(field => ({
        name: field.name, type: field.type, graphqlField: fieldNameOf(field.name),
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
    const kinds = new Map<string, { kind: string; relations: unknown[]; detail?: Record<string, unknown[]> }>();
    for (const { header, section, item } of items) {
      let held = kinds.get(header.kind);
      if (held === undefined) {
        held = { ...header, relations: [], ...(header.detail === undefined ? {} : { detail: { ...header.detail, fields: [], keyEdges: [], relationFields: [] } }) } as typeof held & { kind: string; relations: unknown[] };
        kinds.set(header.kind, held);
      }
      if (section === 'relations') held.relations.push(item);
      else if (section !== '') held.detail?.[section]?.push(item);
    }
    return { kinds: [...kinds.values()] };
  }, { group: row => row.header.kind, limit: args.limit ?? 50, extra, fixHint: 'Request the catalogue without kind details, or narrow kinds.' });
}

/** The citation one pinned source read stands on, resolved in the read's own snapshot. */
export interface EvidenceSupport {
  /** The immutable content entity the fill admitted for this exact content, named completely by its key. */
  readonly target: { readonly kind: string; readonly key: Readonly<Record<string, unknown>> };
  /** The content digest the target's own key holds: what the citation says the bytes were. */
  readonly digest: string;
  /** The path inside the pinned repository the fill read the content at. */
  readonly path: string;
  /** The commit the fill pinned when it read the content, when the evidence named one. */
  readonly commit?: string;
}

/** The row content an oversized file's fill cites instead of its text (the disk extractor's stable tree row), and its digest. */
const rowContentOf = (path: string, blob: string) => JSON.stringify([[path, blob]]);
const rowDigestOf = (path: string, blob: string) => sha256Hex(Buffer.from(rowContentOf(path, blob), 'utf8'));

/**
 * The immutable content target one pinned source read stands on (ADR 0042 R3): the file's own evidence names the
 * content blob the fill admitted for these bytes, and the reader has already verified that the pinned tree holds the
 * graph's blob at the graph's path. Resolved in the read's snapshot, before the pinned bytes are asked for, so the
 * answer never cites a target the graph moved away from under the read. No candidate — a fill that cited only its
 * tree row, a file with no evidence, an ambiguous target — is answered as `evidenceUnavailable`, never as a
 * manufactured target.
 */
export async function evidenceSupport(
  read: ReadContext, manifest: KindsManifest, file: EntityValue, pinned: { readonly path: string; readonly blob: string },
): Promise<EvidenceSupport | undefined> {
  const roles = resolveFileText(manifest);
  const values = await read.taskFields(file, [roles.blob]);
  const held = values.find(({ field }) => field.name === roles.blob);
  if (held === undefined || held.contested || held.selected === null) return undefined;
  const links = await read.taskEvidenceWindow([held.selected], 0, 4);
  const candidates: EvidenceSupport[] = [];
  for (const { item } of links) {
    const named = item as { readonly target?: { readonly uid: string }; readonly locator?: unknown };
    if (named.target === undefined || named.locator === undefined || typeof named.locator !== 'object') continue;
    const locator = named.locator as { readonly path?: unknown; readonly commit?: unknown };
    // The locator's own path, when it states one, must be the path the read took.
    if (locator.path !== undefined && locator.path !== pinned.path) continue;
    const target = await read.taskEntity({ uid: named.target.uid });
    if (target === undefined || typeof target === 'string') continue;
    const declared = manifest.kinds.get(target.kind)?.evidence;
    // A kind that names no digest field, or whose target carries key edges the key alone cannot name, admits no citation.
    if (declared?.immutable !== true || declared.digestField === undefined ||
      (manifest.kinds.get(target.kind)?.keyEdges?.length ?? 0) > 0) continue;
    const digest = target.key[declared.digestField];
    if (typeof digest !== 'string') continue;
    // The stable tree row an oversized fill cites is not the file's text (the disk extractor's own row digest): citing it
    // would stand the lines on another content.
    if (digest === rowDigestOf(pinned.path, pinned.blob)) continue;
    candidates.push({
      target: { kind: target.kind, key: target.key }, digest,
      path: pinned.path,
      ...(typeof locator.commit === 'string' ? { commit: locator.commit } : {}),
    });
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

function clip(text: string): string {
  return Array.from(text.slice(0, 482)).slice(0, 240).join('');
}

function preview(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const shown = clip(value);
  return shown.length === value.length ? value : { preview: shown, truncated: true };
}

export async function search(read: ReadContext, manifest: KindsManifest, contract: GraphContract, args: SharedReadInput<'search_entities'>, page: ReadPage) {
  const { selection, extra } = selectedKinds(args.kinds, contract.vertex.map(kind => kind.name).sort(byCodePoint));
  const limit = args.limit ?? 20;
  const { offset } = page.position;
  const found = await read.developmentMatches(args.query, selection, limit + 1, { offset });
  const kinds = new Map(read.published.kinds.map(kind => [kind.name, kind]));
  const hits = found.slice(0, limit).map(hit => {
    const selector = sourceSelector(manifest, hit.node.kind);
    const textFields = kinds.get(hit.node.kind)?.fields.filter(field => field.type === 'text').map(field => ({ field: field.name })) ?? [];
    if (selector !== undefined) textFields.push({ field: selector });
    textFields.sort((a, b) => byCodePoint(a.field, b.field));
    return {
      ref: { uid: hit.node.uid }, kind: hit.node.kind, label: clip(hit.label),
      match: { field: hit.match.field, preview: hit.match.value, lineStart: hit.line, lineEnd: hit.line, assertionUid: hit.matchAssertion },
      textFields,
    };
  });
  const total = found[0]?.total ?? 0;
  return page.items(hits, result => ({
    hits: result, total,
    coverage: { graph: 'complete', sourceText: 'unavailable', excludedReasons: ['PINNED_TEXT_INDEX_UNAVAILABLE'] },
  }), { next: found.length > limit, extra, fixHint: 'Use a narrower search or look up the entity by UID.' });
}

export function targetError(result: 'invalid' | 'unknown' | 'ambiguous' | undefined, path: string) {
  if (result === 'invalid') return readError('INVALID_ARGUMENT', 'The reference is missing part of its declared identity.', 'Use the entity UID or the complete scalar key and all declared key edges.', path);
  if (result === 'unknown') return readError('UNKNOWN_KIND', 'That kind is not declared.', 'Use graph_overview to find a declared kind.', path);
  if (result === 'ambiguous') return readError('AMBIGUOUS_TARGET', 'More than one visible entity matches the reference.', 'Use search_entities and select a UID.', path);
  return readError('TARGET_UNAVAILABLE', 'The target is unavailable in this view.', 'Use search_entities to find a visible active UID.', path);
}

function textFields(values: Awaited<ReturnType<ReadContext['taskFields']>>, manifest: KindsManifest, kind: string) {
  const source = sourceSelector(manifest, kind);
  return [
    ...values.filter(({ field }) => field.type === 'text').map(({ field, selected, contested }) => ({
      field: field.name, source: 'graph' as const,
      lines: !contested && typeof selected?.value === 'string' ? countLines(selected.value) : undefined,
      citeable: false,
    })),
    ...(source === undefined ? [] : [{ field: source, source: 'pinned' as const, lines: undefined, citeable: false }]),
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
  }, { next: more, positionOf: row => row.next, fixHint: 'Request one UID with a narrower include list, or use read_text for a long field.' });
}

export function graphText(read: ReadContext, entity: EntityValue, field: string) {
  return read.taskFields(entity, [field]).then(fields => fields.find(held => held.field.type === 'text'));
}
