/**
 * A selected schema source the read did not reach is stated (madarch-47vw.29, ALX-2915): the database reader selects the
 * code files its patterns match and reads each one's text through the host, by the repository and the blob the graph names
 * (decision 0037). Two boundaries end a file's read without a text — the graph's `blob` value came back empty, or the host
 * refused the read — and both used to be silent: the file was dropped and the unit answered `complete` over whatever else
 * it read, so a fill that read none of its sources looked successful and the wiki showed an empty database catalogue.
 *
 * The cases run the real plugin in the real host, so the protocol, the closure, the sandbox and the plugin's own reading
 * are the ones a fill uses. Each case drops one boundary: an absent blob, a refused read, a binary answer, every source
 * unread, one file selected twice, and a mass failure whose answer must stay under one message.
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
import { PLUGIN_MESSAGE_BYTES, type FactsOperation, type UnitResult } from '../src/plugin-sdk.js';

const PLUGINS = fileURLToPath(new URL('..', import.meta.url));

/** The reason a file the graph returns no blob for is stated with: a read that never reached the host. */
const NO_BLOB = 'the graph read returned no blob for this file, so its text was not read';

/** The reason a host that refused the read is stated with, ahead of the host's own words. */
const HOST_REFUSAL = 'the host refused this file\'s text:';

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

interface Answer {
  readonly result: UnitResult;
  readonly operations: readonly FactsOperation[];
}

/** Runs one unit of the real plugin over the fixture, through the real host, at the patterns it is given. */
async function run(sources: readonly Source[], patterns: readonly string[]): Promise<Answer> {
  const work = mkdtempSync(join(tmpdir(), 'madarch-db-unread-'));
  const pluginFolder = join(PLUGINS, 'plugins', 'db-schema');
  const closure = closureOf(pluginFolder);
  const operations: FactsOperation[] = [];
  const blobs = new Map(sources.map((source) => [source.path, source.blob]));
  const answers = new Map(sources.filter((source) => source.text !== undefined || source.refusal !== undefined).map((source) => [String(source.blob), source]));
  const host = new PluginHost({
    operations: { async apply(_unitId, _key, operation) { operations.push(operation as FactsOperation); return { accepted: true }; } },
    pluginFolder, closure, repository: work, workRoot: join(work, 'host'),
    trust: 'production', releaseHashes: [closure.hash],
    ...(cgroupParent() === undefined ? {} : { cgroupParent: cgroupParent() }),
    graph: {
      ownFacts: async () => ({ vertices: [], edges: [] }),
      // The graph lists the files its patterns select in code point order, as it does, and names each one's blob through
      // `value`.
      files: async (pattern) => sources.filter((source) => matched(pattern, source.path)).sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
        .map((source) => ({ kind: 'code.file', key: { path: source.path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'app' } } } })),
      value: async (_kind, key, field) => (field === 'blob' ? blobs.get(String(key['path'])) ?? null : null),
    },
    readBlob: async (ask) => {
      const source = answers.get(String(ask.blob));
      if (source?.refusal !== undefined) throw new Error(source.refusal);
      const text = source?.text ?? '';
      return { text, lines: text.split('\n').length, bytes: Buffer.byteLength(text, 'utf8'), binary: source?.binary === true };
    },
  });
  const session = await host.open();
  try {
    const outcome = await session.runUnit({ unitId: 'schema', kind: 'code.database', key: {}, inputs: { patterns: [...patterns] } });
    if (outcome.state !== 'extracted') throw new Error(`the unit was not extracted: ${outcome.cause.code}: ${outcome.cause.message}`);
    return { result: outcome.result, operations };
  } finally {
    await session.close();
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

  test('a file the graph read returned no blob for is stated with its repository, path, line and cause', async () => {
    const answer = await run([
      statesTable('src/first.ts', 'first'),
      { path: 'src/missing.ts', blob: null },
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

  test('a refused host read is stated with the host\'s own words, apart from an absent blob', async () => {
    const answer = await run([
      { path: 'src/refused.ts', blob: 'blob-src/refused.ts', refusal: 'the sandbox refused the read of blob 7f3a' },
      statesTable('src/first.ts', 'first'),
    ], ['src/*.ts']);
    expect(tablesOf(answer)).toEqual(['first']);
    expect(answer.result.end.state).toBe('partial');
    const stated = problemsOf(answer);
    expect(stated).toHaveLength(1);
    // The host states the repository, the blob and the plugin it read for, and the host's own refusal follows: a person
    // reads what was asked and why it was not answered.
    expect(stated[0]).toContain(`app/src/refused.ts:1 ${HOST_REFUSAL} `);
    expect(stated[0]).toContain('the sandbox refused the read of blob 7f3a');
    expect(stated[0]).toContain('"app"');
    expect(stated[0]).toContain('"db-schema"');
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

  test('a file selected by two patterns is stated once', async () => {
    const answer = await run([{ path: 'src/missing.ts', blob: null }], ['src/*.ts', 'src/**/*.ts']);
    // The graph lists the file for both patterns, and the unit says so once: one Set per unit holds the places stated.
    expect(problemsOf(answer)).toEqual([`app/src/missing.ts:1 ${NO_BLOB}`]);
    expect(answer.result.end.state).toBe('partial');
  }, 120_000);

  test('a unit whose every selected source was unread states each one and is never a complete empty answer', async () => {
    const answer = await run([
      { path: 'src/first.ts', blob: null },
      { path: 'src/second.ts', blob: null },
      { path: 'src/nested/third.ts', blob: null },
    ], ['src/**/*.ts']);
    expect(tablesOf(answer)).toEqual([]);
    expect(answer.result.end.state).toBe('partial');
    expect(problemsOf(answer)).toEqual([
      `app/src/first.ts:1 ${NO_BLOB}`,
      `app/src/nested/third.ts:1 ${NO_BLOB}`,
      `app/src/second.ts:1 ${NO_BLOB}`,
    ]);
    // The cause counts the problems and repeats no place list: the list is the answer's `problems`.
    const cause = answer.result.end.state === 'partial' ? answer.result.end.cause : '';
    expect(cause).not.toContain('src/');
    expect(cause).toContain('3 problems left the read incomplete');
  }, 120_000);

  test('a mass failure answers under one message: the stated places fit the bound the host reads', async () => {
    // More files than the whole repository the acceptance reads (3 859), so the bound is measured past the real worst case.
    const sources = Array.from({ length: 4_000 }, (_, at) => ({ path: `src/filled/file-${String(at)}.ts`, blob: null }));
    const started = Date.now();
    const answer = await run(sources, ['src/**/*.ts']);
    const elapsedMs = Date.now() - started;
    expect(problemsOf(answer)).toHaveLength(sources.length);
    expect(answer.result.end.state).toBe('partial');
    // The message the plugin writes is its terminal answer: the unit id, the places and the end. Its vertices travel as
    // operations of their own, one message each, so a mass skip never puts them here.
    const message = JSON.stringify({ jsonrpc: '2.0', id: 'plugin-1', result: { unitId: 'schema', ...answer.result } });
    const bytes = Buffer.byteLength(message, 'utf8');
    expect(bytes).toBeLessThan(PLUGIN_MESSAGE_BYTES);
    // Kept for the record: the byte cost of one stated place and the whole answer under 4 000 of them.
    console.log(`a mass failure of ${String(sources.length)} places answers ${String(bytes)} bytes in ${String(elapsedMs)} ms, ${String(Math.ceil(bytes / sources.length))} bytes a place, under the ${String(PLUGIN_MESSAGE_BYTES)}-byte bound`);
  }, 180_000);
});
