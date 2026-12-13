/**
 * Grades a published graph against the training fixture's reference v4: how many of the reference's domains, glossary
 * terms and `term.in-domain` memberships the graph states, and how much of what it states the reference does not hold.
 *
 * A fact counts when any source the graph cites for it really confirms it (owner's decision, 2026-12-12, ALX-3869). The
 * grader reads every citation of an entity — of its name, its definition, its description, its identifier or any other
 * field — and keeps each one whose locator names the pinned commit, a line range the file holds and the digest of the
 * file's bytes there. Where one of them overlaps the reference's own evidence, the entity is matched; a graph that
 * confirms a term in its definition is therefore found exactly as one that confirms it in its name.
 *
 * Nothing here runs a model or reads a product: the input is the listing answer the capture wrote to `graph.json`, and
 * the only outside command is `git show` of the pinned commit in a checkout of the fixture.
 *
 * Usage: bun scripts/grade-fill-graph.ts <graph.json or folder>... --repository <checkout> [--fixture <folder>] [--json]
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parse } from 'yaml';
import {
  matchEdges, matchNodes, readScoring,
  type GraphEdge, type NodeRecord, type Place, type ReferenceEdge, type ReferenceEntry,
} from './reference-graph-by-place';

/** What `--help` prints: the one form of the command this grader reads. */
export const USAGE = 'Usage: bun scripts/grade-fill-graph.ts <graph.json or folder>... --repository <checkout at the pinned commit> [--fixture <folder>] [--json]';

/** One place a graph states for a fact, as a locator names it: the file, the commit and the bytes it read. */
export interface Locator {
  readonly path: string;
  readonly commit: string;
  readonly digest: string;
  readonly lineStart: number;
  readonly lineEnd: number;
}

/** One citation a graph states: the field it supports, and where it read the words. */
export interface Citation {
  readonly field?: string;
  readonly locator?: Locator | null;
}

/**
 * The places a graph's own citations confirm: every citation whose locator names the pinned commit, a range the file
 * holds and the digest of the bytes there. A citation the checkout cannot confirm contributes nothing, and one
 * confirming place is all a fact needs.
 */
export function citedPlaces(citations: readonly Citation[], confirm: (locator: Locator) => Place | undefined): Place[] {
  const out: Place[] = [];
  for (const citation of citations) {
    const locator = citation.locator;
    if (locator === undefined || locator === null) continue;
    const place = confirm(locator);
    if (place === undefined) continue;
    if (out.some((held) => held.path === place.path && held.startLine === place.startLine && held.endLine === place.endLine)) continue;
    out.push(place);
  }
  return out;
}

/** The fixture's reference, its answer key and the kinds this grader scores, with the checks that keep them in step. */
export interface GradingScope {
  readonly pin: string;
  readonly entries: readonly ReferenceEntry[];
  readonly edges: readonly ReferenceEdge[];
  readonly kinds: readonly string[];
  readonly relations: readonly string[];
}

const scoredKinds = ['domain', 'doc.term'] as const;
const scoredRelations = ['term.in-domain'] as const;

/** Reads the fixture's `answer-key.json`, its reference and its `SCORING.md`, refusing a reference that is not v4. */
export function readScope(fixture: string): GradingScope {
  const answerKey = JSON.parse(readFileSync(join(fixture, 'answer-key.json'), 'utf8')) as {
    fixtureVersion?: number; snapshots?: Record<string, string>;
  };
  const pin = answerKey.snapshots?.['snapshot-final'];
  if (answerKey.fixtureVersion !== 4 || pin === undefined) {
    throw new Error(`${join(fixture, 'answer-key.json')}: this grader scores reference v4 only, not version ${JSON.stringify(answerKey.fixtureVersion)}`);
  }
  const reference = join(fixture, 'reference-graph');
  const scoring = readScoring(readFileSync(join(reference, 'SCORING.md'), 'utf8'));
  for (const name of [...scoredKinds, ...scoredRelations]) {
    const held = scoring.get(name);
    if (held?.scored !== true || held.recall !== true) {
      throw new Error(`${join(reference, 'SCORING.md')}: ${name} must be scored and recalled for this grader to count it`);
    }
  }
  const entries: ReferenceEntry[] = [];
  const edges: ReferenceEdge[] = [];
  for (const file of new Bun.Glob('**/*.yaml').scanSync({ cwd: reference })) {
    const document = parse(readFileSync(join(reference, file), 'utf8')) as {
      nodes?: ReferenceEntry[]; edges?: ReferenceEdge[];
    };
    entries.push(...(document.nodes ?? []).filter((row) => (scoredKinds as readonly string[]).includes(row.kind)));
    edges.push(...(document.edges ?? []).filter((row) => (scoredRelations as readonly string[]).includes(row.relation)));
  }
  return { pin, entries, edges, kinds: [...scoredKinds], relations: [...scoredRelations] };
}

/** One evidence item of a listing answer, as the graph operation states it. */
interface EntityEvidence {
  readonly field: string;
  readonly locator?: Locator | null;
  readonly state?: { readonly historicalValidity?: string };
}

/** One entity of a listing answer, as much of it as the grade reads. */
export interface ListedEntity {
  readonly ref: { readonly uid: string };
  readonly identity: { readonly kind: string };
  readonly label?: string;
  readonly fields?: readonly { readonly field: string; readonly value?: unknown }[];
  readonly edges?: readonly { readonly kind: string; readonly uid: string; readonly direction: string; readonly other: { readonly uid: string } }[];
  readonly evidence?: readonly EntityEvidence[];
}

/**
 * Reads each pinned file once, and answers the place a locator confirms: the range is one the file holds, and the digest
 * is the graph's digest of the bytes it read. A locator naming another commit confirms nothing here.
 */
export function confirmerOf(repository: string, pin: string): (locator: Locator) => Place | undefined {
  const cache = new Map<string, { digest: string; lines: string[] } | undefined>();
  const fileOf = (path: string): { digest: string; lines: string[] } | undefined => {
    if (!cache.has(path)) {
      const shown = Bun.spawnSync(['git', '-C', repository, 'show', `${pin}:${path}`], { stdout: 'pipe', stderr: 'ignore' });
      if (shown.exitCode !== 0) cache.set(path, undefined);
      else {
        const bytes = Buffer.from(shown.stdout);
        const lines = bytes.toString().split(/\r?\n/u);
        if (lines.at(-1) === '') lines.pop();
        cache.set(path, { digest: createHash('sha256').update(bytes).digest('hex'), lines });
      }
    }
    return cache.get(path);
  };
  return (locator) => {
    if (locator.commit !== pin) return undefined;
    const { path, lineStart, lineEnd } = locator;
    if (!Number.isInteger(lineStart) || !Number.isInteger(lineEnd) || lineStart < 1 || lineEnd < lineStart) return undefined;
    const file = fileOf(path);
    if (file === undefined || lineEnd > file.lines.length) return undefined;
    if (file.digest !== locator.digest.toLowerCase()) return undefined;
    return { path, startLine: lineStart, endLine: lineEnd };
  };
}

/** What one sample's grade states: the counts per kind and relation, and the matches behind them. */
export interface Grade {
  readonly sample: string;
  readonly counts: Record<string, { matched: number; actual: number; expected: number; precision: number | null; recall: number }>;
  readonly matchedNodes: [string, string][];
  readonly actualEdges: GraphEdge[];
  readonly matchedEdges: string[][];
  readonly citations: {
    readonly uid: string; readonly label: string | undefined; readonly values: Record<string, unknown>;
    readonly evidence: readonly { readonly field: string; readonly validity: string | undefined; readonly source: Place | null }[];
  }[];
}

/** Grades one listing answer: every entity's confirmed citations, matched against the reference by place. */
export function gradeOf(sample: string, entities: readonly ListedEntity[], scope: GradingScope, confirm: (locator: Locator) => Place | undefined): Grade {
  const nodes: NodeRecord[] = [];
  const graphEdges = new Map<string, GraphEdge>();
  const citations: Grade['citations'][number][] = [];
  for (const entity of entities) {
    if (!scope.kinds.includes(entity.identity.kind)) {
      throw new Error(`${sample}: the listing states an entity of the kind ${entity.identity.kind}, which the reference does not score`);
    }
    const own = entity.evidence ?? [];
    const places = citedPlaces(own, confirm);
    nodes.push({
      key: entity.ref.uid, kind: entity.identity.kind, name: entity.label,
      ...(places.length === 0 ? {} : places.length === 1 ? { place: places[0]! } : { places }),
    });
    citations.push({
      uid: entity.ref.uid, label: entity.label,
      values: Object.fromEntries((entity.fields ?? []).filter((field) => field.value !== undefined).map((field) => [field.field, field.value])),
      evidence: own.map((item) => ({
        field: item.field, validity: item.state?.historicalValidity,
        source: item.locator === undefined || item.locator === null ? null : confirm(item.locator) ?? null,
      })),
    });
    for (const edge of entity.edges ?? []) {
      if (!scope.relations.includes(edge.kind) || edge.direction !== 'out') continue;
      graphEdges.set(edge.uid, { relation: edge.kind, from: entity.ref.uid, to: edge.other.uid });
    }
  }
  const matched = matchNodes(scope.entries, nodes);
  const edges = matchEdges(scope.edges, [...graphEdges.values()], matched.recordToEntry);
  const count = (hit: number, actual: number, expected: number): Grade['counts'][string] =>
    ({ matched: hit, actual, expected, precision: actual === 0 ? null : hit / actual, recall: expected === 0 ? 1 : hit / expected });
  const counts: Record<string, Grade['counts'][string]> = {};
  for (const kind of scope.kinds) {
    const expected = scope.entries.filter((entry) => entry.kind === kind);
    counts[kind] = count(expected.filter((entry) => matched.entryToRecord.has(entry.id)).length,
      nodes.filter((node) => node.kind === kind).length, expected.length);
  }
  for (const relation of scope.relations) {
    const wanted = edges.matched.size + edges.missing.size;
    counts[relation] = count(edges.matched.size, edges.matched.size + edges.extra.size
      + (edges.unmatchedEndpoints.get(relation) ?? 0), wanted);
  }
  return {
    sample, counts, matchedNodes: [...matched.entryToRecord], actualEdges: [...graphEdges.values()],
    matchedEdges: [...edges.matched].map((key) => key.split('\u0000')), citations,
  };
}

/** The listing answer at a path: the file itself, or `graph.json` inside the folder a sample was captured in. */
function listingAt(path: string): ListedEntity[] {
  const file = path.endsWith('.json') ? path : join(path, 'graph.json');
  const document = JSON.parse(readFileSync(file, 'utf8')) as { data?: { entities?: ListedEntity[] } };
  const entities = document.data?.entities;
  if (!Array.isArray(entities)) throw new Error(`${file}: the file states no data.entities`);
  return entities;
}

/**
 * The flags this grader reads, stated once so the command answers the ones every other madarch command answers:
 * `--repository` and `--fixture` name its input, `--json` names the only format it writes, and `--help` states the usage
 * instead of grading (review ALX-3897: a hand-rolled loop refused `--json` and `--help` as unknown options).
 */
export function parseGraderArguments(argv: readonly string[]):
  | { readonly help: true }
  | { readonly help?: undefined; readonly samples: readonly string[]; readonly repository: string; readonly fixture: string } {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      repository: { type: 'string' },
      fixture: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help === true) return { help: true };
  const repository = values.repository ?? '';
  if (positionals.length === 0 || repository === '') {
    throw new Error(`${import.meta.path}: give at least one listing answer and --repository <checkout at the pinned commit>\n${USAGE}`);
  }
  return {
    samples: positionals, repository,
    fixture: values.fixture === undefined ? join(import.meta.dir, '..', 'examples', 'training-repository') : resolve(values.fixture),
  };
}

function main(argv: readonly string[]): number {
  const parsed = parseGraderArguments(argv);
  if (parsed.help === true) {
    console.log(USAGE);
    return 0;
  }
  const scope = readScope(parsed.fixture);
  const confirm = confirmerOf(parsed.repository, scope.pin);
  for (const sample of parsed.samples) {
    const grade = gradeOf(sample, listingAt(sample), scope, confirm);
    console.log(JSON.stringify({
      ...grade, ...grade.counts, counts: undefined,
    }, (_key, value: unknown) => value === undefined ? undefined : value));
  }
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = main(Bun.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
