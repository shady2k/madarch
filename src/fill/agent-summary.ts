import { byCodePoint } from '../model/order.js';
import { prerequisiteKinds } from '../plugin/fill-declarations.js';
import type { PluginSnapshot } from '../graph/plugin-turns.js';
import type { KindDecl, KindsManifest } from '../product/manifest/kinds.js';
import type { attemptReadContext } from './attempt-read-context.js';

const sorted = <Value>(entries: Iterable<readonly [string, Value]>) =>
  Object.fromEntries([...entries].sort(([a], [b]) => byCodePoint(a, b)));

/** Bump when the host guide or fixed ACP prompt envelope changes. Plugin prompt text is pinned by the closure. */
export const FILL_PROMPT_REVISION = 'fill-agent-guide-v1';

export async function agentSummary(
  manifest: KindsManifest, kind: KindDecl,
  reads: Pick<ReturnType<typeof attemptReadContext>, 'inventory' | 'summaryCounts'>,
  snapshots: ReadonlyMap<string, PluginSnapshot>,
  product?: { readonly kind: string; readonly key: Readonly<Record<string, unknown>> },
  language = manifest.language ?? 'en',
): Promise<string> {
  const [files, entities] = await Promise.all([reads.inventory(), reads.summaryCounts()]);
  const types = new Map<string, number>();
  const folders = new Set<string>();
  for (const { path, entry, reader } of files.values()) {
    const filename = entry.path.split('/').at(-1)!;
    const dot = filename.lastIndexOf('.');
    const type = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '(no extension)';
    types.set(type, (types.get(type) ?? 0) + 1);
    const boundary = entry.path.indexOf('/');
    if (boundary !== -1) folders.add((path === entry.path ? '' : reader.repository + '/') + entry.path.slice(0, boundary));
  }
  const entry = manifest.catalog?.kinds.get(kind.name);
  const relations = { in: [...(entry?.relationsIn ?? [])].sort(byCodePoint), out: [...(entry?.relationsOut ?? [])].sort(byCodePoint) };
  const dependencyKinds = new Set(prerequisiteKinds(manifest, kind.name));
  for (const relation of [...relations.in, ...relations.out]) {
    const edge = manifest.edges?.get(relation);
    if (edge === undefined) continue;
    for (const name of [...edge.from, ...edge.to]) if (name !== kind.name) dependencyKinds.add(name);
  }
  const dependencies = [...dependencyKinds].sort(byCodePoint).flatMap(name => {
    const predecessor = snapshots.get(name) ?? [...snapshots].find(([field]) => field.startsWith(name + '.'))?.[1];
    const count = entities?.get(name);
    return predecessor === undefined && !count ? [] : [{ kind: name, ...(count === undefined ? {} : { count }),
      ...(predecessor?.end === undefined ? {} : { coverage: predecessor.end }) }];
  });
  const key = Object.fromEntries((kind.key ?? []).map(name => [name, '<' + name + '>']));
  const example = { key, evidence: { path: 'path/to/source', lineStart: 1, lineEnd: 1, quote: 'Exact source line' } };
  const relatedExample = { ...example, requiredRelations: [
    { kind: '<relation kind>', side: 'from', target: { kind: '<target kind>', key: { name: '<target key>' } } },
  ] };
  return [
    'Graph summary',
    'Languages: ' + JSON.stringify({ product: language, catalogue: Object.keys(entry?.labels ?? {}).sort(byCodePoint) }),
    'Files by type: ' + JSON.stringify(sorted(types)),
    'Top folders: ' + JSON.stringify([...folders].sort(byCodePoint).slice(0, 24)),
    'Entities by kind: ' + JSON.stringify(sorted(entities ?? [])),
    'Filled dependencies: ' + JSON.stringify(dependencies),
    'Relation constraints: ' + JSON.stringify(relations),
    ...(product === undefined || product.kind === kind.name ? [] : [
      'Product context: ' + JSON.stringify({ kind: product.kind, key: product.key }),
    ]),
    '',
    'Use repository-root-relative paths. With several repositories, keep the name prefix shown by ls.',
    'madarch ls [path] [--type <extension>] lists paths in the pinned scope.',
    'madarch cat <path>[:<first>-<last>] ... reads numbered lines. Follow continuation commands on stderr.',
    'madarch grep <text> [path] searches literally in the pinned scope.',
    'madarch show <kind> gives scoped Graph context.',
    'Append one JSON fact per line to out/facts.jsonl. Keep evidence.path, lineStart, lineEnd and the exact quote.',
    'Entity lines have key, optional keyEdges and values. Relation lines have kind, from, to and optional values.',
    'Include each mandatory link listed in Task.requiredRelations in the same entity row. The side is the endpoint occupied by the entity on that row.',
    'Example: ' + JSON.stringify(example),
    'Example with a mandatory link: ' + JSON.stringify(relatedExample),
    'A requiredRelations item may include values and evidence. It inherits the row evidence if omitted. Include a discriminator only when the task requires it.',
    'If any assigned scope is unread, reply with exactly partial. After a complete search reply with exactly complete when you found facts, or exactly none when you found none.',
  ].join('\n');
}
