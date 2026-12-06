/**
 * What the db-schema reader states of a schema beyond the single statement (ALX-3016, package A of the Iteration 1
 * redesign): a session-local `TEMP` table is no table of the product's schema, an identical idempotent
 * `CREATE TABLE IF NOT EXISTS` folds into one table that keeps both its declaring places, the DBMS is named only when
 * the SQL, its types or the code's driver state it, and every fact's evidence carries the pinned commit.
 *
 * The cases run the plugin's own entry point with the SDK stubbed out, as `test/db-schema-facts.test.ts` does: the SQL
 * parser and the reading are the plugin's, and the unit's graph is the one the fixture answers.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import type { ExtractContext, KeyValues, Unit, UnitResult } from '../src/plugin-sdk.js';

/** One file of the fixture repository: the path and its TypeScript source. */
interface Fixture { readonly path: string; readonly lines: readonly string[] }

/** The commit the host pins the fixture repository to: what every fact's evidence names. */
const COMMIT = 'd1527d2c0f4f6e5e3e5d4c3b2a1908070605040302010f0e0d0c0b0a09080706';

const SCHEMA: Fixture = {
  path: 'src/schema.ts',
  lines: [
    'export const SCHEMA = `',
    'CREATE TEMP TABLE madarch_graph_check_trace (stats jsonb) ON COMMIT PRESERVE ROWS;',
    'CREATE TABLE trace_target (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL);',
    '`;',
    '',
  ],
};

const STAMP_ONE: Fixture = {
  path: 'src/stamp.ts',
  lines: [
    'export const STAMP = `CREATE TABLE IF NOT EXISTS madarch_meta.schema_stamp (',
    '  name text PRIMARY KEY,',
    '  stamp text NOT NULL,',
    '  created_at timestamptz NOT NULL DEFAULT now())`;',
    '',
  ],
};

const STAMP_TWO: Fixture = {
  path: 'src/meta.ts',
  lines: [
    "export const META = 'CREATE TABLE IF NOT EXISTS madarch_meta.schema_stamp(name text PRIMARY KEY,stamp text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())';",
    '',
  ],
};

const STAMP_CONFLICT: Fixture = {
  path: 'src/conflict.ts',
  lines: [
    "export const OTHER = 'CREATE TABLE IF NOT EXISTS madarch_meta.schema_stamp(name text PRIMARY KEY, stamp integer NOT NULL)';",
    '',
  ],
};

const PLAIN: Fixture = {
  path: 'src/plain.ts',
  lines: [
    'export const PLAIN = `CREATE TABLE plain (id bigint PRIMARY KEY, name text);`;',
    '',
  ],
};

const PLAIN_REPEAT: Fixture = {
  // The repeat sorts after the plain declaration, so the read meets the plain one first.
  path: 'src/plainrepeat.ts',
  lines: [
    'export const REPEAT = `CREATE TABLE IF NOT EXISTS plain (id bigint PRIMARY KEY, name text);`;',
    '',
  ],
};

/** SQL several databases share: a sequence, a trigger and an identity column are none of them PostgreSQL's alone. */
const SHARED_SYNTAX: Fixture = {
  path: 'src/shared.ts',
  lines: [
    'export const SHARED = `',
    'CREATE SEQUENCE shared_seq;',
    'CREATE TABLE shared (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY);',
    'CREATE TRIGGER shared_touch BEFORE UPDATE ON shared FOR EACH ROW EXECUTE FUNCTION touch();',
    '`;',
    '',
  ],
};

const PLAIN_PLUS_DRIVER: Fixture = {
  path: 'src/client.ts',
  lines: [
    "import { Client } from 'pg';",
    'export const PLAIN = `CREATE TABLE plain (id bigint PRIMARY KEY, name text);`;',
    '',
  ],
};

const FIXTURES: readonly Fixture[] = [SCHEMA, STAMP_ONE, STAMP_TWO, PLAIN];

/** The fixture text as the file holds it. */
function sourceOf(fixture: Fixture): string {
  return fixture.lines.join('\n');
}

interface Run {
  readonly answer: UnitResult;
  readonly digests: ReadonlyMap<string, string>;
}

/** Runs the plugin's extraction over one fixture set, the way the host answers its graph reads. */
async function run(fixtures: readonly Fixture[], repositories: readonly { readonly repository: string; readonly commit: string }[] = [{ repository: 'app', commit: COMMIT }]): Promise<Run> {
  const folder = mkdtempSync(join(tmpdir(), 'db-schema-schema-'));
  try {
    const pluginFolder = new URL('../plugins/db-schema/', import.meta.url);
    const source = readFileSync(new URL('main.ts', pluginFolder), 'utf8');
    writeFileSync(join(folder, 'main.ts'), source.replace("from 'madarch-plugin-sdk'", "from './sdk.ts'"));
    symlinkSync(new URL('node_modules', pluginFolder).pathname, join(folder, 'node_modules'), 'dir');
    const sdkPath = fileURLToPath(new URL('../src/plugin-sdk.ts', import.meta.url));
    writeFileSync(join(folder, 'sdk.ts'), `export { codePointOrder, graphFileBlobs, PLUGIN_MESSAGE_BYTES } from ${JSON.stringify(sdkPath)};
export let plugin;
export async function definePlugin(value) { plugin = value; }`);
    await import(join(folder, 'main.ts'));
    type Extractor = { extract(unit: Unit, context: ExtractContext): Promise<UnitResult> };
    const { plugin } = await import(join(folder, 'sdk.ts')) as { plugin: Extractor };
    const texts = new Map(fixtures.map((fixture) => [fixture.path, sourceOf(fixture)]));
    const context: ExtractContext = {
      facts: { apply: async () => { throw new Error('direct extraction must not write facts'); } },
      signal: new AbortController().signal, heartbeat() {}, progress() {},
      async reconcile() { throw new Error('direct extraction must not invoke reconciliation'); },
      async agent() { throw new Error('no agent requested'); },
      async read(request: { readonly repository: string; readonly blob: string }) {
        const text = texts.get(request.blob);
        if (text === undefined) throw new Error(`the fixture holds no file ${request.blob}`);
        return { text, lines: text.split('\n').length, bytes: Buffer.byteLength(text, 'utf8'), binary: false };
      },
      graph: {
        async ownFacts() { return { vertices: [], edges: [] }; },
        async files() { return fixtures.map((fixture) => ({ kind: 'code.file', key: { path: fixture.path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'app' } } } })); },
        async value<T>(_kind: string, key: KeyValues) { return String(key['path']) as T; },
        async removedEnds() { return { rows: [] }; }, async unevidenced() { return { rows: [] }; },
      },
    };
    const answer = await plugin.extract({ unitId: 'schema', kind: 'code.database', key: {}, inputs: { patterns: ['src/*.ts'], repositories } }, context);
    return { answer, digests: new Map([...texts].map(([path, text]) => [path, createHash('sha256').update(text).digest('hex')])) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const main = await run(FIXTURES);
const vertices = main.answer.vertices ?? [];
const edges = main.answer.edges ?? [];
const problems = (main.answer.problems ?? []).map((problem) => `${problem.path}:${String(problem.line)} ${problem.message}`);

/** One vertex of the answer by kind and name. */
const vertex = (kind: string, name: string) => vertices.find((one) => one.kind === kind && one.key['name'] === name);

test('a session-local TEMP table is no table of the product schema', () => {
  // The measurement object stands in the source and never on a page: the read skips it, its trigger and its function.
  expect(vertex('code.table', 'madarch_graph_check_trace')).toBeUndefined();
  expect(vertices.some((one) => one.kind === 'code.table' && String(one.key['name']).includes('madarch_graph_check_trace'))).toBe(false);
  expect(problems.some((problem) => problem.includes('madarch_graph_check_trace'))).toBe(false);
  // The tables the SQL really declares still stand, with their columns.
  expect(vertex('code.table', 'trace_target')).toBeDefined();
  expect(vertex('code.table', 'plain')).toBeDefined();
});

test('an identical CREATE TABLE IF NOT EXISTS folds into one table that keeps both places', () => {
  const stamp = vertices.filter((one) => one.kind === 'code.table' && one.key['name'] === 'madarch_meta.schema_stamp');
  expect(stamp).toHaveLength(1);
  // The table is one, and every place that declares it is a `code.declared-in` edge of its own.
  const declaredIn = edges.filter((edge) => edge.kind === 'code.declared-in' && edge.from.key['name'] === 'madarch_meta.schema_stamp');
  expect(declaredIn.map((edge) => edge.to.key['path']).sort()).toEqual([STAMP_ONE.path, STAMP_TWO.path].sort());
  expect(declaredIn.map((edge) => edge.evidence?.lineStart).sort()).toEqual([1, 1]);
  // No conflict is reported where the two declarations state the same table.
  expect(problems.some((problem) => problem.includes('duplicate table declaration'))).toBe(false);
  // The columns agree because the two declarations agree: one set stands, not a merged guess.
  const columns = vertices.filter((one) => one.kind === 'code.column' && one.keyEdges?.['code.column-table']?.key['name'] === 'madarch_meta.schema_stamp');
  expect(columns.map((one) => one.key['name']).sort()).toEqual(['created_at', 'name', 'stamp']);
});

test('a repeated declaration that really differs is a conflict naming the difference', async () => {
  const conflicting = await run([STAMP_ONE, STAMP_CONFLICT]);
  const held = (conflicting.answer.problems ?? []).map((problem) => problem.message);
  // The second declaration states `stamp integer` where the first states `stamp text`: that is a difference, and the
  // problem says which column it is about instead of a bare "definitions were not merged".
  expect(held.some((message) => message.includes('unsupported duplicate table declaration') && message.includes('the column stamp differs'))).toBe(true);
  const tables = (conflicting.answer.vertices ?? []).filter((one) => one.kind === 'code.table');
  expect(tables.map((one) => one.key['name'])).toEqual(['madarch_meta.schema_stamp']);
});

test('an identical repeat is no fold while either declaration is not idempotent', async () => {
  const plain = await run([PLAIN, PLAIN_REPEAT]);
  const held = (plain.answer.problems ?? []).map((problem) => problem.message);
  // A plain CREATE TABLE beside an idempotent repeat of the same table is no fold: the plain statement fails a second
  // time a store prepares it, so the read keeps the conflict and names the declaration that is not idempotent.
  expect(held.some((message) => message.includes('unsupported duplicate table declaration') && message.includes('the first declaration is not stated IF NOT EXISTS'))).toBe(true);
  const tables = (plain.answer.vertices ?? []).filter((one) => one.kind === 'code.table');
  expect(tables.map((one) => one.key['name'])).toEqual(['plain']);
});

test('the DBMS is PostgreSQL only when the SQL, its types or the code driver state it', async () => {
  // `jsonb` and `timestamptz` are PostgreSQL's own: the catalogue names the dialect.
  expect(vertex('code.database', 'app')?.values?.['dbms']).toBe('PostgreSQL');
  // A statement several databases share states nothing: no guess, and no "unspecified" invented by the reader.
  const plain = await run([PLAIN]);
  expect(plain.answer.vertices?.find((one) => one.kind === 'code.database')?.values?.['dbms']).toBeNull();
  // A sequence, a trigger and an identity column exist outside PostgreSQL too, so they name no dialect either.
  const shared = await run([SHARED_SYNTAX]);
  expect(shared.answer.vertices?.find((one) => one.kind === 'code.database')?.values?.['dbms']).toBeNull();
  // The code's own driver says it as plainly as the SQL does.
  const driven = await run([PLAIN_PLUS_DRIVER]);
  expect(driven.answer.vertices?.find((one) => one.kind === 'code.database')?.values?.['dbms']).toBe('PostgreSQL');
});

test('every fact rests on the pinned commit as well as its file and lines', () => {
  const withEvidence = [...vertices, ...edges].filter((fact) => fact.evidence !== undefined);
  expect(withEvidence.length).toBeGreaterThan(0);
  for (const fact of withEvidence) {
    // The evidence names the immutable snapshot, its place and the revision the host read the repository at.
    expect(fact.evidence?.target.kind).toBe('code.blob');
    expect(fact.evidence?.commit).toBe(COMMIT);
    expect(fact.evidence?.target.key['digest']).toBe(main.digests.get(String(fact.evidence?.path)));
  }
});
