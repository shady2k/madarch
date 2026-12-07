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
    'CREATE TABLE entry (tenant_id bigint, key jsonb, active boolean);',
    'CREATE INDEX entry_key_hash ON entry (tenant_id,jsonb_hash_extended(key,0));',
    'CREATE INDEX entry_key_gin ON entry USING gin (key);',
    "CREATE INDEX entry_partition ON entry ((key ->> 'partition'), tenant_id, (lower(key ->> 'name'))) WHERE (active OR tenant_id > 0) AND key IS NOT NULL;",
    "CREATE INDEX static_predicate ON entry (tenant_id) WHERE key ->> 'state' = 'madarch_substitution';",
    "CREATE INDEX static_expression ON entry ((key ->> 'madarch_substitution'));",
    'CREATE TABLE dynamic_entry (key jsonb);',
    "CREATE INDEX dynamic_expression ON dynamic_entry ((key ->> '${runtimeKey}'));",
    "CREATE INDEX dynamic_predicate ON dynamic_entry (key) WHERE key ->> 'state' = '${runtimeState}';",
    'CREATE TABLE search_terms (term text);',
    'CREATE INDEX term_prefix ON search_terms (term text_pattern_ops);',
    'CREATE OR REPLACE TRIGGER entry_guard BEFORE INSERT OR UPDATE ON entry',
    '  FOR EACH ROW EXECUTE FUNCTION audit.guard();',
    'CREATE TRIGGER entry_history AFTER DELETE ON entry EXECUTE PROCEDURE audit.history();',
    'CREATE FUNCTION audit.history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$;',
    'CREATE TRIGGER entry_refresh AFTER UPDATE ON entry FOR EACH ROW EXECUTE FUNCTION audit.refresh();',
    'CREATE FUNCTION audit.refresh() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${runtimeBody} END $$;',
    'CREATE OR REPLACE TRIGGER entry_stamp BEFORE UPDATE ON entry FOR EACH ROW EXECUTE FUNCTION audit.stamp();',
    'CREATE FUNCTION audit.stamp() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$;',
    'CREATE TRIGGER entry_replaced BEFORE INSERT ON entry FOR EACH ROW EXECUTE FUNCTION audit.replaced();',
    'CREATE TRIGGER entry_branching BEFORE INSERT ON entry FOR EACH ROW EXECUTE FUNCTION audit.branching();',
    'CREATE TRIGGER entry_restated BEFORE INSERT ON entry FOR EACH ROW EXECUTE FUNCTION audit.restated();',
    'CREATE TRIGGER dynamic_target BEFORE INSERT ON ${runtimeTable} FOR EACH ROW EXECUTE FUNCTION audit.guard();',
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

const EARLY: Fixture = {
  path: 'src/a-early.ts',
  lines: [
    'export const DDL = `',
    'CREATE INDEX early_idx ON declarations (id);',
    'ALTER TABLE declarations ADD PRIMARY KEY (id);',
    '`;',
  ],
};

const DECLARATIONS: Fixture = {
  path: 'src/z-declarations.ts',
  lines: [
    'const CHECK = "CHECK (id IN (1, 2) AND (note IS NULL OR NOT (id = 2)))\\n";',
    'export const DDL = `CREATE TABLE declarations (',
    '  id bigint, note text CONSTRAINT readable_note CHECK (note IS NULL OR note <> \'\'),',
    '  n bigint DEFAULT ${',
    '    defaultAmount',
    '  },',
    '  ${CHECK}',
    ');',
    'CREATE INDEX later_idx ON declarations (note);',
    '`;',
    'export const ONE_LINE = "CREATE TABLE escaped_a (id bigint);\\nCREATE TABLE escaped_b (id bigint);";',
    'export const CONTINUED = "CREATE TABLE continued_a (id bigint); \\',
    'CREATE TABLE continued_b (id bigint);";',
  ],
};

/**
 * A second file stating trigger functions: one body word for word as another file writes it, and one that differs, so the
 * read tells one installed body from a definition two files disagree on (ALX-3074).
 */
const BODIES: Fixture = {
  path: 'src/b-bodies.ts',
  lines: [
    'export const DDL = `',
    'CREATE FUNCTION audit.history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$;',
    'CREATE FUNCTION audit.stamp() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
    '`;',
    '',
  ],
};

/**
 * One file declaring a trigger function, and another that declares the same function and replaces it in place: a
 * replacement is proved only inside the literal that writes it, so the first file's body still stands beside the second
 * file's and the read must not erase the disagreement (ALX-3098).
 */
const DECLARED: Fixture = {
  path: 'src/a-declared.ts',
  lines: [
    'export const DDL = `CREATE FUNCTION audit.replaced() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$;`;',
    '',
  ],
};

const REPLACED: Fixture = {
  path: 'src/b-replaced.ts',
  lines: [
    'export const DDL = `',
    'CREATE FUNCTION audit.replaced() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
    'CREATE OR REPLACE FUNCTION audit.replaced() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;',
    '`;',
    '',
  ],
};

/**
 * Two mutually exclusive branches of one TypeScript file declaring one function: the read cannot prove which branch runs, so
 * the static body written lower in the file does not replace the body the other branch composes at run time (ALX-3098).
 */
const BRANCHES: Fixture = {
  path: 'src/d-branches.ts',
  lines: [
    'export async function install(sql: Sql, composed: boolean) {',
    '  if (composed) {',
    '    await sql`CREATE FUNCTION audit.branching() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${runtimeBody} END $$;`;',
    '  } else {',
    '    await sql`CREATE FUNCTION audit.branching() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;`;',
    '  }',
    '}',
    '',
  ],
};

/** One literal that declares a body and then replaces it: a literal's statements run in order, so the later body stands. */
const RESTATED: Fixture = {
  path: 'src/e-restated.ts',
  lines: [
    'export const DDL = `',
    'CREATE FUNCTION audit.restated() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$;',
    'CREATE OR REPLACE FUNCTION audit.restated() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
    '`;',
    '',
  ],
};

const CONSTRAINTS: Fixture = {
  path: 'src/constraints.ts',
  lines: [
    'export const DDL = `',
    'CREATE TABLE targets (id bigint PRIMARY KEY, code bigint UNIQUE, UNIQUE (id, code), UNIQUE (code, id));',
    'CREATE TABLE references_example (',
    '  ref_id bigint REFERENCES targets, x bigint, y bigint,',
    '  FOREIGN KEY (ref_id) REFERENCES targets (id),',
    '  FOREIGN KEY (ref_id) REFERENCES targets (code),',
    '  FOREIGN KEY (x, y) REFERENCES targets (id, code),',
    '  FOREIGN KEY (x, y) REFERENCES targets (code, id),',
    '  FOREIGN KEY (x, missing) REFERENCES targets (id, code),',
    '  FOREIGN KEY (y, x) REFERENCES targets (id, missing),',
    '  FOREIGN KEY (x, x) REFERENCES targets (id, id)',
    ');',
    'ALTER TABLE references_example ADD FOREIGN KEY (ref_id) REFERENCES targets (id);',
    '`;',
  ],
};

const TEMPLATES: Fixture = {
  path: 'src/templates.ts',
  lines: [
    'export const ddl = `',
    'CREATE TABLE "${runtimeSchema}".outside_scope (id bigint);',
    'CREATE TABLE madarch_substitution (id bigint);',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS "${runtimeIndex}" ON madarch_substitution (id);',
    'CREATE INDEX static_index ON "${runtimeSchema}".outside_scope (id);',
    'CREATE TRIGGER "${runtimeTrigger}" BEFORE INSERT ON madarch_substitution EXECUTE FUNCTION guard();',
    'CREATE TRIGGER runtime_target BEFORE INSERT ON "${runtimeSchema}".outside_scope EXECUTE FUNCTION guard();',
    'CREATE TRIGGER static_trigger BEFORE INSERT ON madarch_substitution EXECUTE FUNCTION guard();',
    '`;',
  ],
};

const BINDINGS: Fixture = {
  path: 'src/bindings.ts',
  lines: [
    "const staticName = 'static_key';",
    "const shadowed = 'do_not_publish';",
    "const rest = 'do_not_publish_rest';",
    "const parameter = 'do_not_publish_parameter';",
    'export function alias({ [staticName]: [name = staticName], staticName: other }: Record<string, string[]>) { return [name, other]; }',
    'export function shadow({ name: [shadowed = staticName], ...rest }: Record<string, string[]>) { return `CREATE TABLE ${shadowed} (id bigint); CREATE TABLE ${rest} (id bigint);`; }',
    'export class Builder { constructor(private parameter: string) { use(`CREATE TABLE ${parameter} (id bigint);`); } }',
    'export const ddl = `CREATE TABLE ${staticName} (id bigint);`;',
  ],
};

const COLUMN_VALUES: Fixture = {
  path: 'src/column-values.ts',
  lines: [
    'export const ddl = `',
    'CREATE TABLE dynamic_fields (',
    '  pk_id bigint DEFAULT ${runtimeDefault} UNIQUE CHECK (pk_id > 0),',
    '  checked_id bigint DEFAULT 7 CHECK (checked_id > ${runtimeCheck}) NOT NULL,',
    '  PRIMARY KEY (pk_id)',
    ');',
    'CREATE TABLE dynamic_fields_no_pk (',
    '  default_id bigint DEFAULT ${runtimeDefault} CHECK (default_id > 0) NOT NULL,',
    '  checked_id bigint CHECK (checked_id > ${runtimeCheck}) CHECK (checked_id < 100) UNIQUE,',
    '  ${runtimeColumn} bigint',
    ');',
    'ALTER TABLE dynamic_fields_no_pk ADD COLUMN added_id bigint DEFAULT ${runtimeDefault} NOT NULL;',
    '`;',
  ],
};

const FIXTURES: readonly Fixture[] = [SCHEMA, OWNER, EARLY, BODIES, DECLARED, REPLACED, BRANCHES, RESTATED, DECLARATIONS, CONSTRAINTS, TEMPLATES, BINDINGS, COLUMN_VALUES];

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
  readonly hashes: number;
}

/** Runs the plugin's extraction over the fixtures, the way the host answers its graph reads. */
async function run(): Promise<Run> {
  const folder = mkdtempSync(join(tmpdir(), 'db-schema-facts-'));
  try {
    const pluginFolder = new URL('../plugins/db-schema/', import.meta.url);
    const source = readFileSync(new URL('main.ts', pluginFolder), 'utf8');
    writeFileSync(join(folder, 'main.ts'), source
      .replace("from 'madarch-plugin-sdk'", "from './sdk.ts'")
      .replace("from 'node:crypto'", "from './hash.ts'"));
    writeFileSync(join(folder, 'hash.ts'), `import { createHash as hash } from 'node:crypto';
export let count = 0;
export function createHash(algorithm) { count += 1; return hash(algorithm); }`);
    symlinkSync(new URL('node_modules', pluginFolder).pathname, join(folder, 'node_modules'), 'dir');
    const sdkPath = fileURLToPath(new URL('../src/plugin-sdk.ts', import.meta.url));
    writeFileSync(join(folder, 'sdk.ts'), `export { codePointOrder, graphFileBlobs, PLUGIN_MESSAGE_BYTES } from ${JSON.stringify(sdkPath)};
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
    const { count } = await import(join(folder, 'hash.ts')) as { count: number };
    return { answer, hashes: count, digests: new Map([...texts].map(([path, text]) => [path, createHash('sha256').update(text).digest('hex')])) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const verdict = await run();
const vertices = verdict.answer.vertices ?? [];
const edges = verdict.answer.edges ?? [];

/** One vertex of the answer by kind and name. */
const vertex = (kind: string, name: string) => vertices.find((one) => one.kind === kind && one.key['name'] === name);

test('trigger definitions keep timing, events, target, function, pinned source and unreadable-body reason', () => {
  const trigger = vertex('code.trigger', 'entry_guard');
  const first = lineOfText(SCHEMA, 'CREATE OR REPLACE TRIGGER entry_guard BEFORE INSERT OR UPDATE ON entry');
  expect(trigger?.keyEdges?.['code.trigger-table']?.key).toEqual({ name: 'entry' });
  expect(trigger?.evidence).toMatchObject({ path: SCHEMA.path, lineStart: first, lineEnd: first + 1 });
  expect(trigger?.values).toEqual({ timing: 'BEFORE', events: ['INSERT', 'UPDATE'], function_name: 'audit.guard', body_unavailable: 'definition-not-found' });
  expect(vertex('code.trigger', 'entry_history')?.values).toEqual({ timing: 'AFTER', events: ['DELETE'], function_name: 'audit.history', body_unavailable: null });
  expect(vertex('code.trigger', 'entry_refresh')?.values).toEqual({ timing: 'AFTER', events: ['UPDATE'], function_name: 'audit.refresh', body_unavailable: 'body-composed-at-runtime' });
  // Two files stating different bodies of one function state no body the read can publish: the reason says so instead of
  // claiming the one installed body a null availability would (ALX-3074). The same body written in two files is one body.
  expect(vertex('code.trigger', 'entry_stamp')?.values).toEqual({ timing: 'BEFORE', events: ['UPDATE'], function_name: 'audit.stamp', body_unavailable: 'ambiguous-definition' });
  expect(vertex('code.trigger', 'dynamic_target')).toBeUndefined();
  const dynamicLine = lineOfText(SCHEMA, 'CREATE TRIGGER dynamic_target BEFORE INSERT ON ${runtimeTable} FOR EACH ROW EXECUTE FUNCTION audit.guard();');
  expect(verdict.answer.problems?.filter(problem => problem.path === SCHEMA.path && problem.line === dynamicLine) ?? []).toEqual([]);
});

test('only actual substitutions in an object key put its declaration outside the static inventory', () => {
  expect(vertices.filter(one => one.evidence?.path === TEMPLATES.path && ['code.table', 'code.index', 'code.trigger'].includes(one.kind))
    .map(one => [one.kind, one.key['name']])).toEqual([
    ['code.trigger', 'static_trigger'],
    ['code.table', 'madarch_substitution'],
  ]);
  expect((verdict.answer.problems ?? []).filter(problem => problem.path === TEMPLATES.path)).toEqual([]);
});

test('a replaced body stands beside another file\'s body, and no textual order erases the disagreement', () => {
  // `src/b-replaced.ts` replaces its own body with `RETURN NULL`, while `src/a-declared.ts` states `RETURN OLD`: the
  // replacement is proved inside the file that writes it, so the two files still state different bodies (ALX-3098).
  expect(vertex('code.trigger', 'entry_replaced')?.values).toMatchObject({ function_name: 'audit.replaced', body_unavailable: 'ambiguous-definition' });
  // Two branches of one file: the static body written lower does not replace the one composed at run time.
  expect(vertex('code.trigger', 'entry_branching')?.values).toMatchObject({ function_name: 'audit.branching', body_unavailable: 'ambiguous-definition' });
  // A `CREATE OR REPLACE` inside one literal is a proved replacement, so the last body that literal states is the one.
  expect(vertex('code.trigger', 'entry_restated')?.values).toMatchObject({ function_name: 'audit.restated', body_unavailable: null });
});

/** What one end of an edge names: its table (from the column's key edge) and the column itself. */
const endName = (end: { key: Record<string, unknown>; keyEdges?: Record<string, { key: Record<string, unknown> }> }): string => `${String(end.keyEdges?.['code.column-table']?.key['name'] ?? '')}.${String(end.key['name'])}`;

/** The foreign keys of the answer, sorted by their columns and then by the constraint that states them. */
const foreignKeys = edges
  .filter((edge) => edge.kind === 'code.foreign-key' && endName(edge.from).startsWith('child.'))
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
  const problems = (verdict.answer.problems ?? []).map((problem) => `${problem.path}:${String(problem.line)} ${problem.message}`);
  // `FOREIGN KEY (m, n) REFERENCES pair (a)` joins two columns to one: the constraint's own line names the problem.
  expect(problems).toContain(`${SCHEMA.path}:${String(lineOfText(SCHEMA, 'FOREIGN KEY (m, n) REFERENCES pair (a),'))} foreign key (m, n) joins 2 columns to 1: the pairs are not stated one to one`);
  // `FOREIGN KEY (n) REFERENCES nopk` names no column, and nopk states no primary key.
  expect(problems).toContain(`${SCHEMA.path}:${String(lineOfText(SCHEMA, 'FOREIGN KEY (n) REFERENCES nopk'))} foreign key (n) references nopk without naming its columns, and that table states no primary key: the referenced columns cannot be proven`);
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

test('indexes preserve expressions, column positions, access methods and SQL predicates', () => {
  expect(vertex('code.index', 'entry_key_hash')?.values).toMatchObject({
    method: 'btree', expressions: ['jsonb_hash_extended(key,0)'], where: null,
  });
  expect(vertex('code.index', 'entry_key_gin')?.values).toMatchObject({ method: 'gin', expressions: [] });
  expect(vertex('code.index', 'entry_partition')?.values).toMatchObject({
    key_parts: [
      { position: 0, key: "key ->> 'partition'" },
      { position: 1, key: 'tenant_id', type: 'bigint' },
      { position: 2, key: "lower(key ->> 'name')" },
    ],
    expressions: ["key ->> 'partition'", "lower(key ->> 'name')"],
    where: '(active OR tenant_id > 0) AND key IS NOT NULL',
  });
  const positions = edges.filter((edge) => edge.kind === 'code.index-columns' && edge.from.key['name'] === 'entry_partition')
    .map((edge) => [edge.to.key['name'], edge.values?.['position']]);
  expect(positions).toEqual([['tenant_id', 1]]);
  expect(vertex('code.table', 'entry')?.values?.['unsupported']).toBeNull();
  const line = lineOfText(SCHEMA, 'CREATE INDEX term_prefix ON search_terms (term text_pattern_ops);');
  expect(vertex('code.index', 'term_prefix')).toBeUndefined();
  expect(vertex('code.table', 'search_terms')?.values?.['unsupported']).toBe(
    `${SCHEMA.path}:${line}: unsupported operator class on index term_prefix: text_pattern_ops`,
  );
});

test('literal SQL marker text is preserved and only real runtime substitutions are refused', () => {
  expect(vertex('code.index', 'static_predicate')?.values?.['where']).toBe("key ->> 'state' = 'madarch_substitution'");
  expect(vertex('code.index', 'static_expression')?.values?.['key_parts']).toEqual([
    { position: 0, key: "key ->> 'madarch_substitution'" },
  ]);
  expect(vertex('code.table', 'entry')?.values?.['unsupported']).toBeNull();
  expect(vertex('code.index', 'dynamic_expression')).toBeUndefined();
  expect(vertex('code.index', 'dynamic_predicate')).toBeUndefined();
  const warning = vertex('code.table', 'dynamic_entry')?.values?.['unsupported'];
  expect(warning).toContain('could not read key 1 on index dynamic_expression');
  expect(warning).toContain('could not read the WHERE predicate on index dynamic_predicate');
});

test('destructuring counts bound names and leaves property keys and default expressions out', () => {
  expect(vertices.filter(one => one.kind === 'code.table' && one.evidence?.path === BINDINGS.path)
    .map(one => one.key['name'])).toEqual(['static_key']);
});

test('the first schema extraction keeps static column facts beside runtime defaults and checks', () => {
  const values = (table: string, name: string) => vertices.find(one => one.kind === 'code.column'
    && one.keyEdges?.['code.column-table']?.key['name'] === table && one.key['name'] === name)?.values;
  expect(values('dynamic_fields', 'pk_id')).toMatchObject({
    type: 'bigint', primary_key: true, unique: true, nullable: false, default: null, check: ['pk_id > 0'],
  });
  expect(values('dynamic_fields', 'checked_id')).toMatchObject({
    type: 'bigint', nullable: false, default: '7', check: [],
  });
  expect(values('dynamic_fields_no_pk', 'default_id')).toMatchObject({
    type: 'bigint', primary_key: false, nullable: false, default: null, check: ['default_id > 0'],
  });
  expect(values('dynamic_fields_no_pk', 'checked_id')).toMatchObject({
    type: 'bigint', primary_key: false, unique: true, check: ['checked_id < 100'],
  });
  expect(values('dynamic_fields_no_pk', 'added_id')).toMatchObject({
    type: 'bigint', nullable: false, default: null,
  });
  expect(vertices.filter(one => one.kind === 'code.column' && one.keyEdges?.['code.column-table']?.key['name'] === 'dynamic_fields_no_pk')
    .map(one => one.key['name'])).toEqual(['added_id', 'checked_id', 'default_id']);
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

test('snapshot hashing runs once per file even when several facts cite that file', () => {
  // Several foreign keys cite one file: its digest is hashed once for every fact that names it.
  expect(foreignKeys.length).toBeGreaterThan(new Set(foreignKeys.map((key) => String(key.evidence?.path ?? ''))).size);
  expect(verdict.hashes).toBe(FIXTURES.length);
});

test('evidence uses original source lines across escapes, continuations and multiline substitutions', () => {
  for (const [name, line] of [['escaped_a', 11], ['escaped_b', 11], ['continued_a', 12], ['continued_b', 13]] as const) {
    expect(vertex('code.table', name)?.evidence).toMatchObject({ path: DECLARATIONS.path, lineStart: line, lineEnd: line });
  }
  expect(vertex('code.index', 'later_idx')?.evidence).toMatchObject({ path: DECLARATIONS.path, lineStart: 9, lineEnd: 9 });
});

test('early ALTER and CREATE INDEX leave CREATE TABLE and its column as the declaring evidence', () => {
  const evidence = { path: DECLARATIONS.path, lineStart: 2, lineEnd: 8 };
  expect(vertex('code.table', 'declarations')?.evidence).toMatchObject(evidence);
  const id = vertices.find(one => one.kind === 'code.column' && one.key['name'] === 'id' && one.keyEdges?.['code.column-table']?.key['name'] === 'declarations');
  expect(id?.evidence).toMatchObject(evidence);
  const relation = edges.find(edge => edge.kind === 'code.declared-in' && edge.from.key['name'] === 'declarations');
  expect(relation?.evidence).toMatchObject(evidence);
  expect(relation?.to.key['path']).toBe(DECLARATIONS.path);
  expect(vertex('code.index', 'early_idx')?.evidence).toMatchObject({ path: EARLY.path, lineStart: 2, lineEnd: 2 });
});

test('column and table CHECK values are SQL including the original Boolean grouping', () => {
  expect(vertex('code.table', 'declarations')?.values?.['constraint']).toEqual([
    'CHECK (id IN (1, 2) AND (note IS NULL OR NOT (id = 2)))',
  ]);
  const note = vertices.find(one => one.kind === 'code.column' && one.key['name'] === 'note' && one.keyEdges?.['code.column-table']?.key['name'] === 'declarations');
  expect(note?.values?.['check']).toEqual(["note IS NULL OR note <> ''"]);
});

test('unnamed FK occurrences stay distinct after resolution and invalid composite keys emit no pairs', () => {
  const keys = edges.filter(edge => edge.kind === 'code.foreign-key' && endName(edge.from).startsWith('references_example.'));
  const groups = Map.groupBy(keys, edge => edge.discriminator);
  const mappings = [...groups.values()].map(group => group.map(edge => [edge.from.key['name'], edge.to.key['name'], edge.values?.['position']]));
  expect(mappings).toEqual([
    [['ref_id', 'id', 0]],
    [['ref_id', 'id', 0]],
    [['ref_id', 'code', 0]],
    [['x', 'id', 0], ['y', 'code', 1]],
    [['x', 'code', 0], ['y', 'id', 1]],
    [['ref_id', 'id', 0]],
  ]);
  const problems = (verdict.answer.problems ?? []).map((problem) => `${problem.path}:${String(problem.line)} ${problem.message}`);
  expect(problems.some((problem) => problem.startsWith(`${CONSTRAINTS.path}:9 foreign key (x, missing) names the column missing`))).toBe(true);
  expect(problems.some((problem) => problem.startsWith(`${CONSTRAINTS.path}:10 foreign key (y, x) references the column targets.missing`))).toBe(true);
  expect(problems.some((problem) => problem.startsWith(`${CONSTRAINTS.path}:11 foreign key (x, x)`))).toBe(true);
});
