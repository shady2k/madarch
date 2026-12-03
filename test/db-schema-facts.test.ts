/**
 * The db-schema facts the database pages are built on (ALX-2610 flow A, task madarch-47vw.17): a foreign key is read as
 * the constraint the SQL states — its pairs in the constraint's own order, its stable identity and each pair's position —
 * so a composite key reads back as one constraint, two foreign keys between the same columns stay two, and a reference
 * that names no column is proven by the referenced table's stated primary key or reported partial. A table CHECK and a
 * composite UNIQUE are the table's constraints, never a column's. Every fact's evidence is the statement that states it
 * (the CREATE, the CREATE INDEX, the ALTER that adds it), its line comes from the parser's UTF-8 byte offsets, and the
 * evidence names the exact source snapshot it was read from.
 *
 * The cases run the plugin's own entry point with the SDK stubbed out, as `test/db-schema-reads.test.ts` does: the SQL
 * parser and the reading are the plugin's, and the unit's graph is the one the fixture answers.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import type { ExtractContext, KeyValues, Unit, UnitResult } from '../src/plugin-sdk.js';

/** One file of the fixture repository: the path, and the lines of its TypeScript source. */
interface Fixture { readonly path: string; readonly lines: readonly string[] }

/** A comment in a script of another width, so a byte offset and a code-unit offset land on different lines. */
const CYRILLIC = Array.from({ length: 12 }, (_, at) => `-- Комментарий к схеме базы данных номер ${at + 1}: связи, ключи и ограничения`);

const SCHEMA: Fixture = {
  path: 'src/schema.ts',
  lines: [
    'export const SCHEMA = `',
    ...CYRILLIC,
    'CREATE TABLE parent (',
    '  id bigint PRIMARY KEY',
    ');',
    'CREATE TABLE pair (',
    '  a bigint,',
    '  b bigint,',
    '  PRIMARY KEY (a, b)',
    ');',
    'CREATE TABLE slot (',
    '  left_id bigint,',
    '  right_id bigint,',
    '  label text,',
    '  UNIQUE (left_id, right_id),',
    '  CHECK (left_id <> right_id)',
    ');',
    'CREATE TABLE child (',
    '  id bigint PRIMARY KEY,',
    '  parent_id bigint REFERENCES parent (id),',
    '  owner_id bigint REFERENCES owner,',
    '  x bigint,',
    '  y bigint,',
    '  m bigint,',
    '  n bigint,',
    '  FOREIGN KEY (x, y) REFERENCES pair (a, b),',
    '  CONSTRAINT child_pair_fkey FOREIGN KEY (x, y) REFERENCES pair (a, b),',
    '  FOREIGN KEY (m, n) REFERENCES pair (a),',
    '  FOREIGN KEY (n) REFERENCES nopk',
    ');',
    'ALTER TABLE child ADD CONSTRAINT child_parent_fk FOREIGN KEY (parent_id) REFERENCES parent (id);',
    'CREATE UNIQUE INDEX slot_pair ON slot (left_id, right_id);',
    '`;',
    '',
  ],
};

const OWNER: Fixture = {
  path: 'src/owner.ts',
  lines: [
    '/** The owner table, declared in a file the schema does not follow, to be found by the join alone. */',
    "export const OWNER = 'CREATE TABLE owner (code text PRIMARY KEY); CREATE TABLE nopk (value bigint);';",
    '',
  ],
};

const FIXTURES: readonly Fixture[] = [SCHEMA, OWNER];

/** The source one fixture file holds. */
const sourceOf = (fixture: Fixture): string => fixture.lines.join('\n');

/** The line one exact text of a fixture stands on, counted from 1. */
const lineOfText = (fixture: Fixture, text: string): number => {
  const at = fixture.lines.findIndex((line) => line.trim() === text.trim());
  if (at < 0) throw new Error(`${fixture.path}: the fixture holds no line ${JSON.stringify(text)}`);
  return at + 1;
};

/** The first and last lines of the statement a fixture line opens, ended by its own `);` or its single line. */
const statementLines = (fixture: Fixture, start: string): [number, number] => {
  const first = lineOfText(fixture, start);
  let last = first;
  while (last < fixture.lines.length && fixture.lines[last - 1]?.trim() !== ');') last += 1;
  return [first, last];
};

interface Run {
  readonly answer: UnitResult;
  readonly digests: ReadonlyMap<string, string>;
}

/** Runs the plugin's extraction over the fixtures, the way the host answers its graph reads. */
async function run(): Promise<Run> {
  const folder = mkdtempSync(join(tmpdir(), 'db-schema-facts-'));
  try {
    const pluginFolder = new URL('../plugins/db-schema/', import.meta.url);
    const source = readFileSync(new URL('main.ts', pluginFolder), 'utf8');
    writeFileSync(join(folder, 'main.ts'), source.replace("from 'madarch-plugin-sdk'", "from './sdk.ts'"));
    symlinkSync(new URL('node_modules', pluginFolder).pathname, join(folder, 'node_modules'), 'dir');
    const sdkPath = fileURLToPath(new URL('../src/plugin-sdk.ts', import.meta.url));
    writeFileSync(join(folder, 'sdk.ts'), `export { graphFileBlobs } from ${JSON.stringify(sdkPath)};
export let plugin;
export async function definePlugin(value) { plugin = value; }`);
    await import(join(folder, 'main.ts'));
    type Extractor = { extract(unit: Unit, context: ExtractContext): Promise<UnitResult> };
    const { plugin } = await import(join(folder, 'sdk.ts')) as { plugin: Extractor };
    const texts = new Map(FIXTURES.map((fixture) => [fixture.path, sourceOf(fixture)]));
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
        async files() { return FIXTURES.map((fixture) => ({ kind: 'code.file', key: { path: fixture.path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'app' } } } })); },
        async value<T>(_kind: string, key: KeyValues) { return String(key['path']) as T; },
        async removedEnds() { return { rows: [] }; }, async unevidenced() { return { rows: [] }; },
      },
    };
    const answer = await plugin.extract({ unitId: 'facts', kind: 'code.database', key: {}, inputs: { patterns: ['src/*.ts'] } }, context);
    return { answer, digests: new Map([...texts].map(([path, text]) => [path, createHash('sha256').update(text).digest('hex')])) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const verdict = await run();
const vertices = verdict.answer.vertices ?? [];
const edges = verdict.answer.edges ?? [];

/** One vertex of the answer by kind and name. */
const vertex = (kind: string, name: string) => vertices.find((one) => one.kind === kind && one.key['name'] === name);

/** What one end of an edge names: its table (from the column's key edge) and the column itself. */
const endName = (end: { key: Record<string, unknown>; keyEdges?: Record<string, { key: Record<string, unknown> }> }): string => `${String(end.keyEdges?.['code.column-table']?.key['name'] ?? '')}.${String(end.key['name'])}`;

/** The foreign keys of the answer, sorted by their columns and then by the constraint that states them. */
const foreignKeys = edges
  .filter((edge) => edge.kind === 'code.foreign-key')
  .map((edge) => ({ from: endName(edge.from), to: endName(edge.to), constraint: (edge.values?.['constraint'] ?? null) as string | null, position: edge.values?.['position'] as number, identity: String(edge.discriminator), evidence: edge.evidence }))
  .sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1
    : left.to < right.to ? -1 : left.to > right.to ? 1
      : left.identity < right.identity ? -1 : left.identity > right.identity ? 1 : 0));

test('a composite key reads back as one constraint, and a second key between the same columns stays its own', () => {
  expect(foreignKeys.map((key) => [key.from, key.to, key.constraint, key.position])).toEqual([
    ['child.owner_id', 'owner.code', null, 0],
    ['child.parent_id', 'parent.id', 'child_parent_fk', 0],
    ['child.parent_id', 'parent.id', null, 0],
    ['child.x', 'pair.a', 'child_pair_fkey', 0],
    ['child.x', 'pair.a', null, 0],
    ['child.y', 'pair.b', 'child_pair_fkey', 1],
    ['child.y', 'pair.b', null, 1],
  ]);
  // Two keys between one column pair are told apart by the constraint they name.
  expect(new Set(foreignKeys.filter((key) => key.from === 'child.parent_id').map((key) => key.identity)).size).toBe(2);
  // One composite key's pairs share the identity and keep the constraint's order.
  const unnamedPairs = foreignKeys.filter((key) => key.constraint === null && key.to.startsWith('pair.'));
  const namedPairs = foreignKeys.filter((key) => key.constraint === 'child_pair_fkey');
  expect(unnamedPairs.map((key) => [key.to, key.position])).toEqual([['pair.a', 0], ['pair.b', 1]]);
  expect(namedPairs.map((key) => [key.to, key.position])).toEqual([['pair.a', 0], ['pair.b', 1]]);
  expect(new Set(unnamedPairs.map((key) => key.identity)).size).toBe(1);
  expect(new Set(namedPairs.map((key) => key.identity)).size).toBe(1);
  expect(unnamedPairs[0]!.identity).not.toBe(namedPairs[0]!.identity);
});

test('a reference that names no column is proven by the target table\'s stated primary key', () => {
  // `REFERENCES owner` names no column: the owner's primary key, stated in another file of the same repository, proves it.
  expect(foreignKeys.find((key) => key.from === 'child.owner_id')).toMatchObject({ to: 'owner.code', constraint: null, position: 0 });
});

test('a key the SQL does not pair, or a reference no primary key proves, ends partial and invents nothing', () => {
  expect(verdict.answer.end.state).toBe('partial');
  const cause = verdict.answer.end.state === 'partial' ? verdict.answer.end.cause : '';
  // `FOREIGN KEY (m, n) REFERENCES pair (a)` joins two columns to one: the constraint's own line names the problem.
  expect(cause).toContain(`${SCHEMA.path}:${String(lineOfText(SCHEMA, 'FOREIGN KEY (m, n) REFERENCES pair (a),'))} foreign key (m, n) joins 2 columns to 1: the pairs are not stated one to one`);
  // `FOREIGN KEY (n) REFERENCES nopk` names no column, and nopk states no primary key.
  expect(cause).toContain(`${SCHEMA.path}:${String(lineOfText(SCHEMA, 'FOREIGN KEY (n) REFERENCES nopk'))} foreign key (n) references nopk without naming its columns, and that table states no primary key: the referenced columns cannot be proven`);
  // Not one edge puts a column where the SQL named none.
  expect(foreignKeys.some((key) => key.from === 'child.m' || key.from === 'child.n' || key.to.startsWith('nopk.'))).toBe(false);
});

test('a table CHECK and a composite UNIQUE are the table\'s constraints, not a column\'s properties', () => {
  const slot = vertex('code.table', 'slot');
  expect(slot?.values?.['constraint']).toEqual(['UNIQUE (left_id, right_id)', 'CHECK (left_id <> right_id)']);
  expect(slot?.values?.['unsupported']).toBeNull();
  const columns = vertices.filter((one) => one.kind === 'code.column' && String(one.keyEdges?.['code.column-table']?.key['name']) === 'slot');
  expect(columns.map((one) => [one.key['name'], one.values?.['unique'], one.values?.['check']])).toEqual([
    ['label', false, []],
    ['left_id', false, []],
    ['right_id', false, []],
  ]);
});

test('each fact\'s evidence is the statement that states it, and its lines come from the parser\'s UTF-8 offsets', () => {
  // The twelve Cyrillic comment lines move byte offsets away from code units: these are the lines a reader opens.
  expect(vertex('code.table', 'parent')?.evidence).toMatchObject({ path: SCHEMA.path, lineStart: statementLines(SCHEMA, 'CREATE TABLE parent (')[0], lineEnd: statementLines(SCHEMA, 'CREATE TABLE parent (')[1] });
  const [childFirst, childLast] = statementLines(SCHEMA, 'CREATE TABLE child (');
  expect(vertex('code.table', 'child')?.evidence).toMatchObject({ path: SCHEMA.path, lineStart: childFirst, lineEnd: childLast });
  // An index's evidence is its own CREATE INDEX.
  const indexLine = lineOfText(SCHEMA, 'CREATE UNIQUE INDEX slot_pair ON slot (left_id, right_id);');
  expect(vertex('code.index', 'slot_pair')?.evidence).toMatchObject({ path: SCHEMA.path, lineStart: indexLine, lineEnd: indexLine });
  const indexColumns = edges.filter((edge) => edge.kind === 'code.index-columns' && edge.from.key['name'] === 'slot_pair').map((edge) => [String(edge.to.key['name']), edge.values?.['position']]);
  expect(indexColumns).toEqual([['left_id', 0], ['right_id', 1]]);
  // A column's evidence is the exact CREATE that states it, and the ALTER's foreign key the ALTER.
  const ownerCode = vertices.find((one) => one.kind === 'code.column' && String(one.keyEdges?.['code.column-table']?.key['name']) === 'owner' && one.key['name'] === 'code');
  expect(ownerCode?.evidence).toMatchObject({ path: OWNER.path, lineStart: 2, lineEnd: 2 });
  const alterLine = lineOfText(SCHEMA, 'ALTER TABLE child ADD CONSTRAINT child_parent_fk FOREIGN KEY (parent_id) REFERENCES parent (id);');
  expect(foreignKeys.find((key) => key.constraint === 'child_parent_fk')?.evidence).toMatchObject({ path: SCHEMA.path, lineStart: alterLine, lineEnd: alterLine });
  expect(foreignKeys.filter((key) => key.constraint === null && key.to.startsWith('pair.')).map((key) => key.evidence?.lineStart)).toEqual([childFirst, childFirst]);
});

test('the evidence names the exact source snapshot: the immutable blob, never another version of the file', () => {
  for (const fixture of FIXTURES) {
    const blob = vertices.find((one) => one.kind === 'code.blob' && one.key['digest'] === verdict.digests.get(fixture.path));
    expect(blob?.values?.['content']).toBe(sourceOf(fixture));
  }
  for (const key of foreignKeys) {
    const path = String(key.evidence?.path ?? '');
    const digest = verdict.digests.get(path);
    expect(digest).toBeString();
    expect(key.evidence?.target.kind).toBe('code.blob');
    expect(key.evidence?.target.key['digest']).toBe(digest);
    expect(Number.isInteger(key.position)).toBe(true);
  }
  // The database says what it can state of its migrations: this reader reads no migration source, so it is never "none".
  expect(vertex('code.database', 'app')?.values?.['migrations']).toBe('not-described');
});
