import { byCodePoint } from '../model/order.js';
import { CONTENT_LANGUAGES } from '../knowledge/units.js';
import { prerequisiteKinds } from '../plugin/fill-declarations.js';
import type { PluginSnapshot } from '../graph/plugin-turns.js';
import { synonymFieldOf, type KindDecl, type KindsManifest } from '../product/manifest/kinds.js';
import type { attemptReadContext } from './attempt-read-context.js';

const sorted = <Value>(entries: Iterable<readonly [string, Value]>) =>
  Object.fromEntries([...entries].sort(([a], [b]) => byCodePoint(a, b)));

/** Bump when the host guide or fixed ACP prompt envelope changes. Plugin prompt text is pinned by the closure. */
export const FILL_PROMPT_REVISION = 'fill-agent-guide-v4';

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
  const languageName = CONTENT_LANGUAGES[language]?.name;
  const targetLanguage = languageName === undefined ? language : `${languageName} (${language})`;
  const synonymField = synonymFieldOf(kind, manifest.valueTypes);
  return [
    'Graph summary',
    'Languages: ' + JSON.stringify({ product: language, catalogue: Object.keys(entry?.labels ?? {}).sort(byCodePoint) }),
    `Output language: write every authored human-readable field (name, definition, descriptions, summaries, question and problem texts) in ${targetLanguage}, translating the meaning from the source documents and code.`,
    'Keep verbatim quotes, source text, Markdown excerpts, and other fields that copy source content (such as content or anchors) in their original language without translation.',
    'Keep code and technical identifiers verbatim without translation (identifier, table and column names, file paths, code symbols such as archived_at or note_tags).',
    ...(synonymField === undefined ? [] : [
      `When a source document or code names a term in another language (for example "Note"), keep the original wording among the ${synonymField} values.`,
    ]),
    `Translating authored human-readable wording into ${targetLanguage} is required; evidence must still point to the exact source lines that support the meaning.`,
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
    'Send confirmed facts in batches using madarch submit --stdin as you examine sources; do not defer all facts until the end.',
    'Send a JSON object with vertices, edges and any problems using madarch submit --stdin.',
    'Vertices name kind, key, and any keyEdges and values. Edges name kind, from and to, and any values or discriminator. Include the required edges from the task in the same batch as their vertices.',
    'Copy evidenceBase from madarch cat --json into evidence and add the inclusive lineStart and lineEnd.',
    'Correct a rejected row whole using the same submit command and the returned factId.',
    'After the search submit the end marker in a separate final call, even when nothing was found. If coverage is incomplete submit an end object with state partial and a cause.',
    'Example: {"end":{"state":"complete"}}',
  ].join('\n');
}
