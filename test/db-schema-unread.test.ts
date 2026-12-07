/**
 * A selected schema source the read did not reach is stated (madarch-47vw.29, ALX-2915): the database reader selects the
 * code files its patterns match and reads each one's text through the host, by the repository and the blob the graph names
 * (decision 0037). Two boundaries end a file's read without a text — the graph's `blob` value came back empty, or the host
 * refused the read — and both used to be silent: the file was dropped and the unit answered `complete` over whatever else
 * it read, so a fill that read none of its sources looked successful and the wiki showed an empty database catalogue.
 *
 * The cases run the real plugin in the real host, so the protocol, the closure, the sandbox and the plugin's own reading
 * are the ones a fill uses. Each case drops one boundary: an absent blob, a refused read, a binary answer, every source
 * unread, one file selected twice, and a mass failure whose answer must stay under one message. The frame weighed here is
 * the one the plugin truly writes, read where the host reads it, never a reconstruction from an assumed request id.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'bun:test';
import { closureOf } from '../src/plugin/closure.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { PluginHost } from '../src/plugin/host.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { codePointOrder, PLUGIN_MESSAGE_BYTES, type FactsOperation, type UnitResult } from '../src/plugin-sdk.js';

const PLUGINS = fileURLToPath(new URL('..', import.meta.url));

/** The reason a file the graph returns no blob for is stated with: a read that never reached the host. */
const NO_BLOB = 'the graph read returned no blob for this file, so its text was not read';

/** The reason a refused host read is stated with: the boundary is named, and the host's own words are not repeated. */
const HOST_REFUSAL = "the host refused this file's text, so it was not read";

/** The reason a binary answer is stated with: the host answered, and its answer carries no text. */
const BINARY = 'the host returned this file as binary, so its text was not read';

/** The reason this machine cannot run a plugin, when it cannot: the cases that need one are skipped with it. */
const sandboxProblem: string | undefined = await (async (): Promise<string | undefined> => {
  if (process.env['MADARCH_PLUGIN_SANDBOX'] === 'off') return undefined;
  const parent = cgroupParent();
  const delegation = checkCgroupDelegation(parent);
  if (delegation !== undefined) return delegation.message;
  const problem = await sandboxSetupProblem({ cgroupParent: parent });
  return problem?.message;
})();

/** One file of the fixture repository: its path, the blob the graph names for it, and the text the host answers. */
interface Source {
  readonly path: string;
  /** The blob the graph names for the file (the host reads by it); `null` states that the read returned no blob. */
  readonly blob: string | null;
  /** What the host answers for the blob: the file's text, a refusal, or a binary answer. */
  readonly text?: string;
  readonly refusal?: string;
  readonly binary?: boolean;
}

/** Whether a pattern selects a fixture path: the two forms the catalogue's database kinds name. */
function matched(pattern: string, path: string): boolean {
  if (pattern === 'src/*.ts') return /^src\/[^/]+\.ts$/u.test(path);
  if (pattern === 'src/**/*.ts') return /^src\/.*\.ts$/u.test(path);
  throw new Error(`${import.meta.path}: the fixture holds no rule for pattern ${pattern}`);
}

/** One fixture source that states one table. */
const statesTable = (path: string, table: string): Source => ({
  path,
  blob: `blob-${path}`,
  text: `export const DDL = "CREATE TABLE ${table} (id bigint PRIMARY KEY);";`,
});

/** One message the host read off the plugin's standard output, as the host weighed it. */
interface Frame {
  readonly value: Record<string, unknown>;
  readonly bytes: number;
}

interface Answer {
  readonly result: UnitResult;
  readonly operations: readonly FactsOperation[];
  /** Every message the plugin wrote, in the order the host read it, at the bytes the host weighed. */
  readonly frames: readonly Frame[];
}

/** The message the unit answered by: the frame carrying a `result`, as the host received it. */
function answerFrame(answer: Answer): Frame {
  const answered = answer.frames.filter((frame) => frame.value['result'] !== undefined);
  const last = answered.at(-1);
  if (last === undefined) throw new Error(`${import.meta.path}: the unit answered no frame`);
  return last;
}

/** The cause a partial answer ends with, or nothing for another end. */
function causeOf(result: UnitResult): string {
  return result.end.state === 'partial' ? result.end.cause : '';
}

/** Runs one unit of the real plugin over the fixture, through the real host, at the patterns it is given. */
async function run(sources: readonly Source[], patterns: readonly string[], options: { readonly reversed?: boolean; readonly incompleteFiles?: boolean } = {}): Promise<Answer> {
  const work = mkdtempSync(join(tmpdir(), 'madarch-db-unread-'));
  const pluginFolder = join(PLUGINS, 'plugins', 'db-schema');
  const closure = closureOf(pluginFolder);
  const operations: FactsOperation[] = [];
  const blobs = new Map(sources.map((source) => [source.path, source.blob]));
  const answers = new Map(sources.filter((source) => source.text !== undefined || source.refusal !== undefined).map((source) => [String(source.blob), source]));
  // The host's own reader is the one under test: the frames are taken where it takes them, and handed straight on.
  const frames: Frame[] = [];
  const prototype = PluginHost.prototype as unknown as { receive(this: PluginHost, value: unknown, bytes: number): void };
  const captured = prototype.receive;
  prototype.receive = function (this: PluginHost, value: unknown, bytes: number): void {
    if (typeof value === 'object' && value !== null) frames.push({ value: value as Record<string, unknown>, bytes });
    captured.call(this, value, bytes);
  };
  const host = new PluginHost({
    operations: { async apply(_unitId, _key, operation) { operations.push(operation as FactsOperation); return { accepted: true }; } },
    pluginFolder, closure, repository: work, workRoot: join(work, 'host'),
    trust: 'production', releaseHashes: [closure.hash],
    ...(cgroupParent() === undefined ? {} : { cgroupParent: cgroupParent() }),
    graph: {
      ownFacts: async () => ({ vertices: [], edges: [] }),
      // The graph lists the files its patterns select, and names each one's blob through `value`. The order is the
      // fixture's own, so a case that reverses it proves the answer's order never depends on the order it was listed in.
      files: async (pattern) => {
        const listed = sources.filter((source) => matched(pattern, source.path)).sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
        if (options.reversed === true) listed.reverse();
        return listed.map((source) => ({ kind: 'code.file', key: { path: source.path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'app' } } } }));
      },
      value: async (_kind, key, field) => (field === 'blob' ? blobs.get(String(key['path'])) ?? null : null),
    },
    readBlob: async (ask) => {
      const source = answers.get(String(ask.blob));
      if (source?.refusal !== undefined) throw new Error(source.refusal);
      const text = source?.text ?? '';
      return { text, lines: text.split('\n').length, bytes: Buffer.byteLength(text, 'utf8'), binary: source?.binary === true };
    },
  });
  try {
    const session = await host.open();
    try {
      const outcome = await session.runUnit({ unitId: 'schema', kind: 'code.database', key: {}, inputs: { patterns: [...patterns], incompleteFiles: options.incompleteFiles } });
      if (outcome.state !== 'extracted') throw new Error(`the unit was not extracted: ${outcome.cause.code}: ${outcome.cause.message}`);
      return { result: outcome.result, operations, frames };
    } finally {
      await session.close();
    }
  } finally {
    prototype.receive = captured;
    rmSync(work, { recursive: true, force: true });
  }
}

/** The tables the unit published, by name: they travel through the host's operations, not the answer's message. */
const tablesOf = (answer: Answer): string[] => answer.operations
  .flatMap((operation) => operation.vertices ?? [])
  .filter((vertex) => vertex.kind === 'code.table')
  .map((vertex) => String(vertex.key['name'])).sort();

/** The places the unit stated, as one comparable line each. */
const problemsOf = (answer: Answer): string[] => (answer.result.problems ?? [])
  .map((problem) => `${problem.repository ?? ''}/${problem.path}:${String(problem.line)} ${problem.message}`);

describe.skipIf(sandboxProblem !== undefined)('the database reader states a selected source its read did not reach', () => {
  test('readable sources keep their facts, the answer is complete and it states no problem', async () => {
    const answer = await run([statesTable('src/first.ts', 'first'), statesTable('src/second.ts', 'second')], ['src/*.ts']);
    expect(tablesOf(answer)).toEqual(['first', 'second']);
    expect(answer.result.end).toEqual({ state: 'complete' });
    expect(answer.result.problems ?? []).toEqual([]);
  }, 120_000);

  const outsideStaticScope: Source = {
    path: 'src/template.ts', blob: 'template',
    text: 'export const ddl = `CREATE TABLE "${runtimeTable}" (id bigint);`;',
  };

  test('an incomplete inventory stays partial even when every listed source is readable', async () => {
    const answer = await run([statesTable('src/first.ts', 'first'), outsideStaticScope], ['src/*.ts'], { incompleteFiles: true });
    expect(tablesOf(answer)).toEqual(['first']);
    expect(answer.result.end.state).toBe('partial');
    expect(causeOf(answer.result)).toContain('file inventory is incomplete');
    expect(answer.operations.flatMap(operation => operation.removals ?? [])).toEqual([]);
  }, 120_000);

  test('a runtime table template cannot hide a missing field or a SQL parse failure', async () => {
    const field = { path: 'src/field.ts', blob: 'field', text: 'export const ddl = `ALTER TABLE first ADD COLUMN ${runtimeColumn} text;`;' };
    const broken = { path: 'src/broken.ts', blob: 'broken', text: 'export const ddl = `CREATE TABLE broken (;`;' };
    const foreignKey = { path: 'src/relation.ts', blob: 'relation', text: 'export const ddl = `ALTER TABLE first ADD FOREIGN KEY (id) REFERENCES ${runtimeTable} (id);`;' };
    const unclosed = { path: 'src/unclosed.ts', blob: 'unclosed', text: "export const ddl = `CREATE TABLE unclosed (id text DEFAULT ');`;" };
    const answer = await run([statesTable('src/first.ts', 'first'), outsideStaticScope, field, broken, foreignKey, unclosed], ['src/*.ts']);
    expect(answer.result.end.state).toBe('partial');
    expect(problemsOf(answer)).toEqual([
      expect.stringContaining('app/src/broken.ts:1 the SQL parser refused'),
      expect.stringContaining('app/src/field.ts:1'),
      expect.stringContaining('app/src/relation.ts:1'),
      expect.stringContaining('app/src/unclosed.ts:1 the SQL parser refused'),
    ]);
    expect(answer.operations.flatMap(operation => operation.vertices ?? []).map(vertex => vertex.key['name']))
      .not.toContain('madarch_substitution');
  }, 120_000);

  test('a file the graph read returned no blob for is stated with its repository, path, line and cause', async () => {
    const answer = await run([
      statesTable('src/first.ts', 'first'),
      { path: 'src/missing.ts', blob: null },
      outsideStaticScope,
    ], ['src/*.ts']);
    // The readable source still states its table: one unread file never silences the others.
    expect(tablesOf(answer)).toEqual(['first']);
    expect(answer.result.end.state).toBe('partial');
    expect(problemsOf(answer)).toEqual([`app/src/missing.ts:1 ${NO_BLOB}`]);
    // No blob means no request was made: the file's own read never reached the host.
    expect(problemsOf(answer).some((line) => line.includes(HOST_REFUSAL))).toBe(false);
    // A partial answer removes nothing it published before.
    expect(answer.operations.flatMap((operation) => operation.removals ?? [])).toEqual([]);
  }, 120_000);

  test('a refused host read is stated as a refusal, apart from an absent blob, and never repeats the host\'s words', async () => {
    // A refusal such as the host writes one: an OS error naming the product's own absolute path (src/plugin/file-reads.ts).
    const refusal = "EACCES: permission denied, open '/home/product/repos/app/src/refused.ts'";
    const answer = await run([
      { path: 'src/refused.ts', blob: 'blob-src/refused.ts', refusal },
      statesTable('src/first.ts', 'first'),
    ], ['src/*.ts']);
    expect(tablesOf(answer)).toEqual(['first']);
    expect(answer.result.end.state).toBe('partial');
    // The place and the boundary are stated; the host's account of it is not repeated, because a reader-facing reason
    // must never carry a product path or an OS error (ALX-2923).
    expect(problemsOf(answer)).toEqual([`app/src/refused.ts:1 ${HOST_REFUSAL}`]);
    const frame = JSON.stringify(answerFrame(answer).value);
    expect(frame).not.toContain('/home/product');
    expect(frame).not.toContain('EACCES');
    expect(frame).not.toContain('permission denied');
    // The two boundaries stay apart: a refusal names the host, an absent blob does not claim one was asked.
    expect(problemsOf(answer).some((line) => line.includes(NO_BLOB))).toBe(false);
  }, 120_000);

  test('a binary answer is stated as a binary file, not as a refusal', async () => {
    const answer = await run([
      { path: 'src/binary.ts', blob: 'blob-src/binary.ts', text: 'binary', binary: true },
      statesTable('src/first.ts', 'first'),
    ], ['src/*.ts']);
    expect(tablesOf(answer)).toEqual(['first']);
    expect(problemsOf(answer)).toEqual([`app/src/binary.ts:1 ${BINARY}`]);
  }, 120_000);

  test('a file selected by two patterns is stated once, whichever order the patterns come in', async () => {
    const first = await run([{ path: 'src/missing.ts', blob: null }], ['src/*.ts', 'src/**/*.ts']);
    const second = await run([{ path: 'src/missing.ts', blob: null }], ['src/**/*.ts', 'src/*.ts']);
    // The graph lists the file for both patterns, and the unit says so once: one place per file, not one per selection.
    expect(problemsOf(first)).toEqual([`app/src/missing.ts:1 ${NO_BLOB}`]);
    expect(problemsOf(second)).toEqual(problemsOf(first));
    expect(first.result.end.state).toBe('partial');
  }, 120_000);

  test('a unit whose every selected source was unread states each one and is never a complete empty answer', async () => {
    const answer = await run([
      { path: 'src/first.ts', blob: null },
      { path: 'src/second.ts', blob: null },
      { path: 'src/nested/third.ts', blob: null },
    ], ['src/**/*.ts']);
    expect(tablesOf(answer)).toEqual([]);
    expect(answer.result.end.state).toBe('partial');
    // The order is the reader's own: repository, then path by code point, then the line.
    expect(problemsOf(answer)).toEqual([
      `app/src/first.ts:1 ${NO_BLOB}`,
      `app/src/nested/third.ts:1 ${NO_BLOB}`,
      `app/src/second.ts:1 ${NO_BLOB}`,
    ]);
    // The cause counts the problems and repeats no place list: the list is the answer's `problems`.
    const cause = causeOf(answer.result);
    expect(cause).not.toContain('src/');
    expect(cause).toContain('3 problems left the read incomplete');
  }, 120_000);

  test('a mass failure keeps its true frame under the host\'s one-message bound and counts every place it omits', async () => {
    // The review's own case (ALX-2923): more files than the whole repository the acceptance reads (3 859), every path
    // with a legal 145-character directory segment, which alone weighs the answer past the bound.
    const segment = 'd'.repeat(145);
    const paths = Array.from({ length: 4_000 }, (_, at) => `src/${segment}/file-${String(at)}.ts`);
    const sources = paths.map((path) => ({ path, blob: null }));
    const started = Date.now();
    const answer = await run(sources, ['src/**/*.ts']);
    const elapsedMs = Date.now() - started;
    const frame = answerFrame(answer);
    // The host weighed this very frame: its bytes are the line the plugin wrote, without the newline that delimits it.
    expect(frame.bytes).toBe(Buffer.byteLength(JSON.stringify(frame.value), 'utf8'));
    expect(frame.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
    expect(problemsOf(answer)).not.toEqual([]);
    expect(answer.result.end.state).toBe('partial');
    const placed = answer.result.problems ?? [];
    const omitted = paths.length - placed.length;
    expect(placed.length).toBeGreaterThan(0);
    expect(omitted).toBeGreaterThan(0);
    // The places that fit are the first ones in the reader's order, and the count says so: shown + omitted = every place.
    const ordered = [...paths].sort(codePointOrder);
    expect(placed.map((problem) => problem.path)).toEqual(ordered.slice(0, placed.length));
    const cause = causeOf(answer.result);
    expect(cause).toContain(`${String(paths.length)} problems left the read incomplete`);
    expect(cause).toContain(`${String(placed.length)} stated`);
    expect(cause).toContain(`${String(omitted)} omitted`);
    // Kept for the record: the frame's size, the places it carries and what one place costs.
    console.log(`a mass failure of ${String(paths.length)} places answers ${String(frame.bytes)} bytes with ${String(placed.length)} placed and ${String(omitted)} omitted in ${String(elapsedMs)} ms, under the ${String(PLUGIN_MESSAGE_BYTES)}-byte bound`);
  }, 180_000);

  test('a mass failure of long refusals and multibyte paths stays bounded and carries neither the host path nor its error', async () => {
    // Long refusals naming a product path in many bytes, and paths whose characters cost more than one byte each: the
    // bound is counted in bytes, so a path that fits in characters does not fit in the message.
    const segment = 'д'.repeat(220);
    const paths = Array.from({ length: 2_000 }, (_, at) => `src/${segment}/поле-${String(at)}.ts`);
    const sources = paths.map((path) => ({ path, blob: `blob-${path}`, refusal: `EACCES: permission denied, open '/home/product/repos/app/${'x'.repeat(200)}/${path}'` }));
    const answer = await run(sources, ['src/**/*.ts']);
    const frame = answerFrame(answer);
    expect(frame.bytes).toBe(Buffer.byteLength(JSON.stringify(frame.value), 'utf8'));
    expect(frame.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
    expect(answer.result.end.state).toBe('partial');
    const placed = answer.result.problems ?? [];
    expect(placed.length).toBeGreaterThan(0);
    expect(placed.every((problem) => problem.message === HOST_REFUSAL)).toBe(true);
    const cause = causeOf(answer.result);
    expect(cause).toContain(`${String(placed.length)} stated`);
    expect(cause).toContain(`${String(paths.length - placed.length)} omitted`);
    const written = JSON.stringify(frame.value);
    expect(written).not.toContain('/home/product');
    expect(written).not.toContain('EACCES');
    expect(written).not.toContain('permission denied');
  }, 180_000);

  test('a place the answer has no room for at all is still counted, and the unit never ends complete over it', async () => {
    // One path longer than the answer's room for a record, and short enough that the read naming it still crosses the
    // protocol whole: the longest path that request holds is measured here, so the case fails wherever either bound stops
    // holding rather than at a length written down by hand.
    const requestRoom = (path: string): number => Buffer.byteLength(JSON.stringify({
      jsonrpc: '2.0', id: 'plugin-1', method: 'graph.value', params: { kind: 'code.file', key: { path }, field: 'blob' },
    }), 'utf8');
    const longest = PLUGIN_MESSAGE_BYTES - requestRoom('') - 100;
    const path = `src/${'p'.repeat(longest - 'src/'.length - '.ts'.length)}.ts`;
    expect(requestRoom(path)).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
    const answer = await run([{ path, blob: null }], ['src/**/*.ts']);
    const frame = answerFrame(answer);
    expect(frame.bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
    expect(answer.result.end.state).toBe('partial');
    // Nothing of this place fits, and the answer says so instead of reporting the read as complete.
    expect(answer.result.problems ?? []).toEqual([]);
    const cause = causeOf(answer.result);
    expect(cause).toContain('1 problem left the read incomplete');
    expect(cause).toContain('0 stated');
    expect(cause).toContain('1 omitted');
  }, 120_000);

  test('the same places are stated in the same order whatever order the graph lists them in', async () => {
    const sources: Source[] = [
      statesTable('src/a.ts', 'a'),
      { path: 'src/b.ts', blob: null },
      { path: 'src/c.ts', blob: 'blob-src/c.ts', refusal: 'the reader could not open its sandbox' },
      { path: 'src/d.ts', blob: 'blob-src/d.ts', text: 'binary', binary: true },
      { path: 'src/e.ts', blob: null },
    ];
    const forward = await run(sources, ['src/*.ts', 'src/**/*.ts']);
    const backward = await run(sources, ['src/**/*.ts', 'src/*.ts'], { reversed: true });
    expect(problemsOf(backward)).toEqual(problemsOf(forward));
    expect(causeOf(backward.result)).toBe(causeOf(forward.result));
    expect(problemsOf(forward)).toEqual([
      `app/src/b.ts:1 ${NO_BLOB}`,
      `app/src/c.ts:1 ${HOST_REFUSAL}`,
      `app/src/d.ts:1 ${BINARY}`,
      `app/src/e.ts:1 ${NO_BLOB}`,
    ]);
  }, 120_000);
});
