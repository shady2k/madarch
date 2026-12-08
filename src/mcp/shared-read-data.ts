import { fieldNameOf, kindTypeNameOf, typeNameOf } from '../graphql/names.js';
import { byCodePoint } from '../model/order.js';
import { declaredKindFields, fileTextKind, type KindsManifest } from '../product/manifest/kinds.js';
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
  const parts = await Promise.all(resolved.map(async (entity, index) => {
    if (entity === undefined || typeof entity === 'string') return [{ index, error: targetError(entity, `/targets/${index}`) }];
    const [identity, label, values] = await Promise.all([
      read.taskIdentity(entity), read.taskLabel(entity), read.taskFields(entity),
    ]);
    const text = textFields(values, manifest, entity.kind);
    const header = { index, ref: { uid: entity.uid }, identity, label: clip(label) };
    const append = (section: string, items: readonly unknown[]) => items.map(item => ({ index, header, section, item }));
    const opinions = values.flatMap(({ field, candidates, contested, selected }) =>
      [...candidates].sort((a, b) => byCodePoint(a.id, b.id)).map(row => ({
        field: field.name, row, selected: !contested && selected?.id === row.id,
      })));
    return [
      { index, header, section: '', item: undefined },
      ...append('textFields', text),
      ...(include.includes('fields') ? append('fields', values.map(({ field, selected, contested }) => ({
        field: field.name,
        ...(contested ? { state: 'disputed' } : selected === null ? { state: 'unset' } : { state: 'resolved', value: preview(selected.value) }),
      }))) : []),
      ...(include.includes('edges') ? append('edges', (await read.taskLinks(entity, 'from')).map(({ other, ...link }) => ({ ...link, other: { uid: other.uid } }))) : []),
      ...(include.includes('backlinks') ? append('backlinks', (await read.taskLinks(entity, 'to')).map(({ other, ...link }) => ({ ...link, other: { uid: other.uid } }))) : []),
      ...(include.includes('opinions') ? append('opinions', opinions.map(({ field, row, selected }) => ({
        field, assertionUid: row.id, producer: { uid: row.source }, selected, value: preview(row.value), language: row.language,
      }))) : []),
      ...(include.includes('evidence') ? append('evidence', (await Promise.all(opinions.map(async ({ field, row }) =>
        (await read.taskEvidence(row)).map(evidence => ({
          field, assertionUid: row.id, producer: { uid: row.source }, ...evidence,
        })))).then(results => results.flat()))) : []),
    ];
  }));
  return page.items(parts.flat().slice(page.position.offset), rows => {
    const entities = new Map<number, Record<string, unknown>>();
    const missing = [];
    for (const row of rows) {
      if ('error' in row) { missing.push({ index: row.index, error: row.error }); continue; }
      let held = entities.get(row.index);
      if (held === undefined) {
        held = { ...row.header, textFields: [], ...Object.fromEntries(include.map(section => [section, []])) };
        entities.set(row.index, held);
      }
      if (row.section !== '') (held[row.section] as unknown[]).push(row.item);
    }
    return { entities: [...entities.values()], missing };
  }, { fixHint: 'Request one UID with a narrower include list, or use read_text for a long field.' });
}

export function graphText(read: ReadContext, entity: EntityValue, field: string) {
  return read.taskFields(entity, [field]).then(fields => fields.find(held => held.field.type === 'text'));
}
