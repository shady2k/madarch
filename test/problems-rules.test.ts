/**
 * The rules of the Problems page's code and documents sections
 * (madarch-m38l.19): every rule reads facts and says one sentence, a place, an
 * entity and an evidence path. The facts here are the graph's own shapes, so
 * a rule is tested without an agent, a fill or a source file.
 */
import { describe, expect, test } from 'bun:test';
import type { GraphEntity, RelationEdge } from '../src/knowledge/graph-read.js';
import type { Resolution } from '../src/knowledge/resolve.js';
import type { Question } from '../src/loop/entities.js';
import { evaluateCode, type CodeSnapshot } from '../src/problems/code.js';
import { evaluateDocuments } from './problems-documents-fixture.js';
import { unimplementedRuleNotes } from '../src/problems/rules.js';
import { STARTER_PROBLEM_RULES } from './catalog-data-fixture.js';
import { DEFAULT_THRESHOLDS, SONAR_KINDS, PROBLEM_SEVERITIES, problemId, type ProblemSettings, type RuleSetting } from '../src/problems/types.js';

/** A page's badge counts the work still open: a closed problem is history. */
const openProblemsOf = (problems: readonly { readonly entity?: { readonly key?: string } | null; readonly closed: boolean }[], key: string): number =>
  problems.filter((problem) => problem.entity?.key === key && !problem.closed).length;
import type { ProblemDraft } from '../src/problems/types.js';

const span = (path: string, line = 3) => ({ path, lineStart: line, lineEnd: line, byteStart: 0, byteEnd: 0 });
const entity = (key: string, label: string, properties: Record<string, unknown> = {}, at?: ReturnType<typeof span>): GraphEntity => ({
  key, kind: key.slice(0, key.indexOf(':')), label, properties, nodeIds: [key], scope: 'repo', ...(at === undefined ? {} : { span: at }),
});
const edge = (from: string, to: string): RelationEdge => ({
  from: { uid: from, key: from, kind: from.slice(0, from.indexOf(':')), label: from },
  to: { uid: to, key: to, kind: to.slice(0, to.indexOf(':')), label: to },
  properties: {},
});
const empty = (): CodeSnapshot => ({
  fileKind: 'code.file',
  files: [], symbols: [], cycles: [], routes: [], operations: [], dependencies: [], packages: [],
  envVars: [], envDefinitions: [], inputs: [], builds: [], sinks: [], debts: [],
  flows: [], serves: [], defines: [], usesDependency: [], notes: [],
});
const snapshot = (patch: Partial<CodeSnapshot>): CodeSnapshot => ({ ...empty(), ...patch });
// The rules are the starter set's, as a product's manifest writes them; a test edits one field of one rule.
const settings = (patch: { thresholds?: ProblemSettings['thresholds']; rules?: Record<string, Partial<RuleSetting>> } = {}): ProblemSettings => {
  const base: ProblemSettings = { rules: Object.fromEntries(STARTER_PROBLEM_RULES.map(({ id, ...setting }) => [id, setting])), thresholds: { ...DEFAULT_THRESHOLDS } };
  const rules: Record<string, RuleSetting> = { ...base.rules };
  for (const [id, setting] of Object.entries(patch.rules ?? {})) rules[id] = { ...(base.rules[id] ?? {}), ...setting } as RuleSetting;
  return { ...base, ...patch, rules };
};
const found = (problems: readonly ProblemDraft[], rule: string): ProblemDraft[] => problems.filter((problem) => problem.rule === rule);
const only = (problems: readonly ProblemDraft[], rule: string): ProblemDraft => {
  const rows = found(problems, rule);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

describe('the code section', () => {
  test('a dependency cycle names the files, the ring and the lines of the first', () => {
    const problems = evaluateCode(snapshot({
      cycles: [entity('code.cycle:file:src/a.ts|src/b.ts', 'src/a.ts → src/b.ts → src/a.ts', {
        cycleLevel: 'file', memberKeys: ['code.file:src/a.ts', 'code.file:src/b.ts'], cycleLinks: ['code.file:src/a.ts -> code.file:src/b.ts', 'code.file:src/b.ts -> code.file:src/a.ts'],
      }, span('src/a.ts', 7))],
    }), settings()).problems;
    const problem = only(problems, 'dependency.cycle');
    expect(problem).toMatchObject({ section: 'code', kind: 'dependency-cycle', sonar: 'bug', severity: 'major', file: 'src/a.ts', line: 7, scope: { type: 'file', path: 'src/a.ts' } });
    expect(problem.text).toEqual({ code: 'cycleFiles', args: { names: 'a.ts, b.ts' } });
    expect(problem.evidence.map((link) => link.key)).toEqual(['code.file:src/a.ts', 'code.file:src/b.ts']);
    expect(problem.place.href).toContain('code.file');
    expect(problem.entity?.key).toBe('code.cycle:file:src/a.ts|src/b.ts');
  });

  test('untrusted input into a string-built SQL statement gives the whole path input → builder → sink', () => {
    const problems = evaluateCode(snapshot({
      inputs: [entity('code.input:req.query.q', 'req.query.q', {}, span('src/orders.ts', 20))],
      builds: [entity('code.sql-build:src/orders.ts#30', 'selectOrders', {}, span('src/orders.ts', 30))],
      sinks: [entity('code.sql-sink:src/orders.ts#35', 'db.query', {}, span('src/orders.ts', 35))],
      flows: [edge('code.input:req.query.q', 'code.sql-build:src/orders.ts#30'), edge('code.sql-build:src/orders.ts#30', 'code.sql-sink:src/orders.ts#35')],
    }), settings()).problems;
    const problem = only(problems, 'security.sql-input');
    expect(problem).toMatchObject({ sonar: 'vulnerability', severity: 'blocker', file: 'src/orders.ts', line: 35, identity: 'code.sql-sink:src/orders.ts#35\u0000code.sql-build:src/orders.ts#30' });
    expect(problem.text).toEqual({ code: 'sqlInput', args: { inputs: 'req.query.q', build: 'selectOrders', sink: 'db.query' } });
    expect(problem.evidence.map((link) => link.label)).toEqual(['req.query.q', 'selectOrders', 'db.query']);
    expect(problem.scope).toEqual({ type: 'file', path: 'src/orders.ts' });
  });

  test('a route outside the auth group is a vulnerability only where the same service protects the same path root', () => {
    const problems = evaluateCode(snapshot({
      routes: [
        entity('code.route:GET /orders', 'GET /orders', { ownerKey: 'shop', path: '/orders', authGroup: true }, span('src/routes.ts', 4)),
        entity('code.route:GET /orders/export', 'GET /orders/export', { ownerKey: 'shop', path: '/orders/export', authGroup: false, handlerKey: 'code.symbol:src/routes.ts#exportOrders', handlerPath: 'src/routes.ts' }, span('src/routes.ts', 9)),
        entity('code.route:GET /healthz', 'GET /healthz', { ownerKey: 'shop', path: '/healthz', authGroup: false }, span('src/routes.ts', 14)),
        entity('code.route:GET /open', 'GET /open', { ownerKey: 'public', path: '/open', authGroup: false }, span('src/public.ts', 3)),
      ],
    }), settings()).problems;
    const problem = only(problems, 'security.export-route');
    expect(problem).toMatchObject({ sonar: 'vulnerability', severity: 'critical', file: 'src/routes.ts', line: 9, target: 'code.route:GET /orders/export' });
    expect(problem.text).toEqual({ code: 'routeOutsideAuthGroup', args: { route: 'GET /orders/export', root: 'orders', service: 'shop' } });
    expect(problem.evidence.map((link) => link.key)).toEqual(['code.route:GET /orders/export', 'code.symbol:src/routes.ts#exportOrders']);
  });

  
  test('a hotspot is both large and often changed: size × churn over the manifest thresholds', () => {
    const problems = evaluateCode(snapshot({
      files: [
        entity('code.file:src/hot.ts', 'src/hot.ts', { path: 'src/hot.ts', lines: 300, commitCount: 50, role: 'source' }),
        entity('code.file:src/cold.ts', 'src/cold.ts', { path: 'src/cold.ts', lines: 300, commitCount: 2, role: 'source' }),
      ],
    }), settings()).problems;
    const problem = only(problems, 'hotspot');
    expect(problem).toMatchObject({ file: 'src/hot.ts', sonar: 'code-smell', severity: 'major' });
    expect(problem.text).toEqual({ code: 'hotspot', args: { path: 'src/hot.ts', count: 300, commits: 50, score: 15000 } });
  });

  test('a generated, dependency or test file is not a large-file problem', () => {
    const problems = evaluateCode(snapshot({
      files: [
        entity('code.file:src/large.ts', 'src/large.ts', { path: 'src/large.ts', lines: 900, class: 'code' }),
        entity('code.file:dist/bundle.js', 'dist/bundle.js', { path: 'dist/bundle.js', lines: 9000, class: 'generated' }),
        entity('code.file:vendor/lib.ts', 'vendor/lib.ts', { path: 'vendor/lib.ts', lines: 9000, class: 'dependency' }),
        entity('code.file:test/large.test.ts', 'test/large.test.ts', { path: 'test/large.test.ts', lines: 9000, class: 'test' }),
      ],
    }), settings()).problems;
    expect(found(problems, 'large-file').map((problem) => problem.file)).toEqual(['src/large.ts']);
  });

  test('a dead export names the symbol and the file it is exported from', () => {
    const problem = only(evaluateCode(snapshot({
      symbols: [entity('code.symbol:src/a.ts#unused', 'unused', { deadExport: true }, span('src/a.ts', 12))],
    }), settings()).problems, 'dead-export');
    expect(problem).toMatchObject({ sonar: 'code-smell', severity: 'minor', scope: { type: 'symbol', key: 'code.symbol:src/a.ts#unused' } });
    expect(problem.text).toEqual({ code: 'deadExport', args: { symbol: 'unused', path: 'src/a.ts' } });
  });

  test('TODO and FIXME are two rules, each reading the marker the syntax tree put on a comment', () => {
    const debts = [
      entity('code.debt:src/a.ts#10', 'TODO: charge tax', { markerWord: 'TODO', text: 'charge tax', path: 'src/a.ts', line: 10 }, span('src/a.ts', 10)),
      entity('code.debt:src/a.ts#20', 'FIXME: retry twice', { markerWord: 'FIXME', text: 'retry twice', path: 'src/a.ts', line: 20 }, span('src/a.ts', 20)),
    ];
    const problems = evaluateCode(snapshot({ debts }), settings()).problems;
    expect(only(problems, 'debt.todo')).toMatchObject({ sonar: 'code-smell', severity: 'info', line: 10, text: { code: 'debt', args: { marker: 'TODO', path: 'src/a.ts', body: 'charge tax' } } });
    expect(only(problems, 'debt.fixme')).toMatchObject({ sonar: 'code-smell', severity: 'minor', line: 20, text: { code: 'debt', args: { marker: 'FIXME', path: 'src/a.ts', body: 'retry twice' } } });
  });

  test('the same literal in two files is not a secret: PORT=3000 is a setting, not a vulnerability', () => {
    const problems = evaluateCode(snapshot({
      envVars: [entity('code.env-var:shop/PORT', 'PORT', { name: 'PORT', required: true })],
      envDefinitions: [
        entity('code.env-definition:docker-compose.yml#5', 'PORT · shop · docker-compose.yml', { value: '3000' }, span('docker-compose.yml', 5)),
        entity('code.env-definition:.env.example#2', 'PORT · shop · .env.example', { value: '3000' }, span('.env.example', 2)),
      ],
      defines: [edge('code.env-definition:docker-compose.yml#5', 'code.env-var:shop/PORT'), edge('code.env-definition:.env.example#2', 'code.env-var:shop/PORT')],
    }), settings()).problems;
    expect(found(problems, 'config.required-dev-value')).toEqual([]);
  });

  
  
  test('a direct dependency nobody imports is unused; a transitive one is not judged', () => {
    const problems = evaluateCode(snapshot({
      dependencies: [
        entity('code.dependency:lodash', 'lodash', { name: 'lodash', version: '4.17.21', dependencyClass: 'explicit' }, span('package.json', 12)),
        entity('code.dependency:left-pad', 'left-pad', { name: 'left-pad', scope: 'transitive' }, span('package-lock.json', 3)),
      ],
    }), settings({ rules: { 'dependency.declared-unused': { enabled: true } } })).problems;
    const problem = only(problems, 'dependency.declared-unused');
    expect(problem).toMatchObject({ sonar: 'code-smell', severity: 'minor' });
    expect(problem.text).toEqual({ code: 'dependencyDeclaredUnused', args: { dependency: 'lodash (4.17.21)', path: 'package.json' } });
  });

  test('a third-party import no manifest declares is a bug; a declared or standard library import is not', () => {
    const problems = evaluateCode(snapshot({
      packages: [
        entity('code.package:left-pad', 'left-pad', { name: 'left-pad', external: true, standardLibrary: false, versionStatus: 'not-declared' }, span('src/a.ts', 1)),
        entity('code.package:zod', 'zod', { name: 'zod', external: true, standardLibrary: false, versionStatus: 'declared' }, span('src/a.ts', 2)),
        entity('code.package:node:fs', 'node:fs', { name: 'node:fs', external: true, standardLibrary: true, versionStatus: 'not-declared' }, span('src/a.ts', 3)),
      ],
    }), settings()).problems;
    const problem = only(problems, 'dependency.used-undeclared');
    expect(problem).toMatchObject({ sonar: 'bug', severity: 'major' });
    expect(problem.text).toEqual({ code: 'dependencyUsedUndeclared', args: { name: 'left-pad', path: 'src/a.ts' } });
  });

  test('a contract operation no route serves is a bug, with the operation page as its entity', () => {
    const problem = only(evaluateCode(snapshot({
      operations: [entity('code.operation:orders.read', 'orders.read', {}, span('openapi.yaml', 30))],
    }), settings()).problems, 'contract.operation-without-route');
    expect(problem).toMatchObject({ sonar: 'bug', severity: 'major', file: 'openapi.yaml', line: 30 });
    expect(problem.text.code).toBe('operationWithoutRoute');
    expect(problem.text.args).toMatchObject({ operation: 'orders.read', path: 'openapi.yaml' });
  });

  test('a route of a service the contract covers, which the contract does not declare, is a bug', () => {
    const problems = evaluateCode(snapshot({
      routes: [
        entity('code.route:GET /orders', 'GET /orders', { ownerKey: 'shop', path: '/orders' }, span('src/routes.ts', 4)),
        entity('code.route:GET /orders/export', 'GET /orders/export', { ownerKey: 'shop', path: '/orders/export' }, span('src/routes.ts', 9)),
      ],
      operations: [entity('code.operation:orders.read', 'orders.read')],
      serves: [edge('code.route:GET /orders', 'code.operation:orders.read')],
    }), settings()).problems;
    const problem = only(problems, 'contract.route-without-operation');
    expect(problem).toMatchObject({ sonar: 'bug', severity: 'minor', line: 9 });
    expect(problem.text.code).toBe('routeWithoutOperation');
    expect(problem.text.args).toMatchObject({ route: 'GET /orders/export', path: 'src/routes.ts' });
  });

  test('a service the contract owns is judged even when none of its routes matched an operation', () => {
    const problems = evaluateCode(snapshot({
      routes: [
        entity('code.route:GET /new', 'GET /new', { ownerKey: 'shop', path: '/new' }, span('src/routes.ts', 4)),
        entity('code.route:GET /elsewhere', 'GET /elsewhere', { ownerKey: 'other', path: '/elsewhere' }, span('src/other.ts', 4)),
      ],
      // The contract names the service it is for; no route of the service serves an operation, so no serves edge exists.
      operations: [entity('code.operation:contracts/openapi/shop.yaml#GET:/orders', 'GET /orders', { ownerKey: 'shop', path: '/orders' })],
    }), settings()).problems;
    expect(found(problems, 'contract.route-without-operation').map((problem) => problem.target)).toEqual(['code.route:GET /new']);
  });

  test('a route the contract serves with a secured operation is reported even under another path root; a public one is not', () => {
    const problems = evaluateCode(snapshot({
      routes: [
        entity('code.route:GET /orders', 'GET /orders', { ownerKey: 'shop', path: '/orders', authGroup: true }, span('src/routes.ts', 4)),
        entity('code.route:GET /export', 'GET /export', { ownerKey: 'shop', path: '/export' }, span('src/routes.ts', 6)),
        entity('code.route:GET /open', 'GET /open', { ownerKey: 'shop', path: '/open' }, span('src/routes.ts', 8)),
        entity('code.route:GET /healthz', 'GET /healthz', { ownerKey: 'shop', path: '/healthz' }, span('src/routes.ts', 10)),
      ],
      operations: [
        entity('code.operation:contracts/openapi/shop.yaml#GET:/export', 'GET /export', { ownerKey: 'shop', path: '/export', openToCallers: false }),
        entity('code.operation:contracts/openapi/shop.yaml#GET:/open', 'GET /open', { ownerKey: 'shop', path: '/open', openToCallers: true }),
      ],
      serves: [
        edge('code.route:GET /export', 'code.operation:contracts/openapi/shop.yaml#GET:/export'),
        edge('code.route:GET /open', 'code.operation:contracts/openapi/shop.yaml#GET:/open'),
      ],
    }), settings()).problems;
    const foundRoutes = found(problems, 'security.export-route');
    expect(foundRoutes.map((problem) => problem.target)).toEqual(['code.route:GET /export']);
    expect(foundRoutes[0]!.text.code).toBe('routeOutsideAuthContract');
    expect(foundRoutes[0]!.evidence.map((link) => link.key)).toContain('code.operation:contracts/openapi/shop.yaml#GET:/export');
  });

  test('the manifest switches a rule off and changes its severity without changing the engine', () => {
    const cycle = entity('code.cycle:file:src/a.ts', 'src/a.ts', { cycleLevel: 'file', memberKeys: ['code.file:src/a.ts'] }, span('src/a.ts', 1));
    expect(evaluateCode(snapshot({ cycles: [cycle] }), settings({ rules: { 'dependency.cycle': { enabled: false } } })).problems).toEqual([]);
    const problem = only(evaluateCode(snapshot({ cycles: [cycle] }), settings({ rules: { 'dependency.cycle': { severity: 'blocker' } } })).problems, 'dependency.cycle');
    expect(problem.severity).toBe('blocker');
  });
});

describe('the documents section', () => {
  const resolveNothing = async (url: string): Promise<Resolution> => url.includes('README')
    ? { state: 'broken', target: 'doc:README.md#discounts', reason: 'the graph has no such ground', why: { code: 'no-document', path: 'README.md' } }
    : { state: 'ok', target: url.replace('madarch:', ''), kind: 'entity', label: url, href: null };
  const resolveAll = async (): Promise<Resolution> => ({ state: 'ok', target: 'doc:README.md#discounts', kind: 'doc.section', label: 'Discounts', href: null });
  const question = (patch: Partial<Question>): Question => ({
    slug: 'discount', id: 'question:discount', file: 'docs/questions/discount.md', title: 'Which discount?', type: 'contradiction', status: 'open',
    about: ['domain:orders'], askedIn: 'domain:orders', askedAt: '2026-10-23T10:00:00.000Z', question: 'Which?', why: 'The README and the code disagree.',
    sides: [{ claim: 'Ten percent.', grounds: ['doc:README.md#discounts'] }, { claim: 'Whatever the caller passes.', grounds: ['code.file\u003asrc/a.ts'] }],
    answer: null, resolvedBy: [], resolvedAt: null, writtenAt: [], ...patch,
  });
  const documents = (questions: Question[], patch: { rules?: Record<string, Partial<RuleSetting>> } = {}, resolve: (url: string) => Promise<Resolution> = resolveAll) => evaluateDocuments({ questions, resolve, settings: settings(patch) });

  test('a contradiction is a bug and carries both sides in one reason and the question in its evidence', async () => {
    const problem = only((await documents([question({})])).problems, 'document.contradiction');
    expect(problem).toMatchObject({ section: 'documents', sonar: 'bug', severity: 'major', file: 'docs/questions/discount.md', line: 1, entity: { key: 'question:discount' } });
    expect(problem.text).toEqual({ code: 'documentContradiction', args: { title: 'Which discount?', sides: 'Ten percent. / Whatever the caller passes.' } });
    expect(problem.evidence.map((link) => link.key)).toEqual(['question:discount', 'doc:README.md#discounts', 'code.file:src/a.ts', 'domain:orders']);
  });

  test('an ambiguous term is a code smell for a person to settle', async () => {
    const problem = only((await documents([question({ type: 'ambiguous-term', title: 'What is an order?' })])).problems, 'document.ambiguous-term');
    expect(problem).toMatchObject({ sonar: 'code-smell', severity: 'minor' });
    expect(problem.text).toEqual({ code: 'documentAmbiguous', args: { title: 'What is an order?' } });
  });

  test('undocumented behaviour and a gap are the same rule, with the question\'s why as the reason', async () => {
    for (const type of ['undocumented', 'gap'] as const) {
      const problem = only((await documents([question({ type, why: 'No document says what happens after midnight.' })])).problems, 'document.undocumented');
      expect(problem).toMatchObject({ sonar: 'code-smell', severity: 'major' });
      expect(problem.text).toEqual({ code: 'documentUndocumentedWhy', args: { title: 'Which discount?', why: 'No document says what happens after midnight.' } });
    }
  });

  test('a ground that no longer resolves is a stale statement, beside whatever rule the question type feeds', async () => {
    const result = await documents([question({})], {}, resolveNothing);
    expect(found(result.problems, 'document.stale')).toHaveLength(1);
    expect(only(result.problems, 'document.stale').text).toEqual({ code: 'documentStale', args: { target: 'doc:README.md#discounts' } });
    expect(found(result.problems, 'document.contradiction')).toHaveLength(1);
  });

  test('a resolved question is no longer a problem, and a switched-off rule is not run', async () => {
    expect((await documents([question({ resolvedBy: ['domain:orders'] })])).problems).toEqual([]);
    expect(found((await documents([question({})], { rules: { 'document.contradiction': { enabled: false } } })).problems, 'document.contradiction')).toEqual([]);
    expect(found((await documents([question({})], { rules: { 'document.stale': { enabled: false } } }, resolveNothing)).problems, 'document.stale')).toEqual([]);
  });

  test('each problem has a stable id, not a position', async () => {
    const first = (await documents([question({})])).problems[0]!;
    const second = (await documents([question({ slug: 'other', id: 'question:other', title: 'Other', file: 'docs/questions/other.md' })])).problems[0]!;
    expect(first).not.toBe(second);
    expect(problemId('document.contradiction', 'question:discount\u0000document.contradiction')).toBe('document.contradiction\u0000question:discount\u0000document.contradiction');
  });
});


describe('a page badge', () => {
  test('counts the open problems of the entity and leaves closed ones to history', () => {
    const page = 'code.file:src/a.ts';
    const problems = [
      { entity: { key: page, label: 'a.ts', href: null } as const, closed: false },
      { entity: { key: page, label: 'a.ts', href: null } as const, closed: true },
      { entity: { key: 'code.file:src/b.ts', label: 'b.ts', href: null } as const, closed: false },
    ];
    expect(openProblemsOf(problems, page)).toBe(1);
    expect(openProblemsOf(problems, 'code.file:src/none.ts')).toBe(0);
  });
});

describe('the rules of another section', () => {
  test('the code section runs the code\'s rules only, and the starter set says nothing about the others', () => {
    // madarch-8bdc.13: every documents and wiki rule of the starter set came back as a note "the engine does not
    // implement", because the code section ran the whole manifest.
    const judged = evaluateCode(snapshot({}), settings());
    expect(judged.notes.filter((note) => note.message.includes('does not implement'))).toEqual([]);
    expect(unimplementedRuleNotes(settings())).toEqual([]);
  });

  test('a rule whose predicate no section implements is one note, whatever section it names', () => {
    // The manifest reader refuses such a rule; a settings object a caller builds can still name one, and it is said once.
    const inCode = settings({ rules: { 'custom.unknown': { predicate: 'no-such-predicate', section: 'code' } } });
    const codeNotes = unimplementedRuleNotes(inCode);
    expect(codeNotes).toHaveLength(1);
    expect(codeNotes[0]!.message).toContain('the rule custom.unknown names the predicate "no-such-predicate", which the engine does not implement');
    // The page reads the note by its key and its arguments, so the rule and the predicate it names are the note's own.
    expect(codeNotes[0]!.textKey).toBe('ruleUnimplemented');
    expect(codeNotes[0]!.textArgs).toEqual({ rule: 'custom.unknown', predicate: 'no-such-predicate' });
    // The rule is not run either: a code rule the code section does not implement gives no finding and no second note.
    expect(evaluateCode(snapshot({}), inCode).notes.filter((note) => note.message.includes('does not implement'))).toEqual([]);
    const inDocuments = settings({ rules: { 'custom.unknown': { predicate: 'no-such-predicate', section: 'documents' } } });
    expect(unimplementedRuleNotes(inDocuments)).toHaveLength(1);
    // A disabled rule runs nothing and says nothing.
    expect(unimplementedRuleNotes(settings({ rules: { 'custom.unknown': { predicate: 'no-such-predicate', section: 'code', enabled: false } } }))).toEqual([]);
  });
});

describe('the rule set as data', () => {
  test('the starter manifest declares every rule, each with its section, Sonar kind, severity, label and action', async () => {
    expect(STARTER_PROBLEM_RULES.length).toBeGreaterThan(20);
    for (const rule of STARTER_PROBLEM_RULES) {
      expect(rule.id).toBeTruthy();
      expect(['code', 'documents', 'wiki']).toContain(rule.section);
      expect(SONAR_KINDS).toContain(rule.sonar);
      expect(PROBLEM_SEVERITIES).toContain(rule.severity);
      expect(rule.label.en.length).toBeGreaterThan(0);
      expect(rule.label.ru.length).toBeGreaterThan(0);
      expect(['task', 'none']).toContain(rule.action);
      expect(rule.predicate.length).toBeGreaterThan(0);
    }
    expect(new Set(STARTER_PROBLEM_RULES.map((rule) => rule.id)).size).toBe(STARTER_PROBLEM_RULES.length);
    expect(new Set(STARTER_PROBLEM_RULES.map((rule) => rule.kind)).size).toBe(STARTER_PROBLEM_RULES.length);
  });

  test('the three sections have their rules, and every code and documents finding offers a task', () => {
    expect(STARTER_PROBLEM_RULES.filter((rule) => rule.section === 'code').map((rule) => rule.id).sort()).toEqual([
      'config.required-dev-value',
      'contract.operation-without-route',
      'contract.route-without-operation',
      'dead-export',
      'debt.fixme',
      'debt.todo',
      'dependency.cycle',
      'dependency.declared-unused',
      'dependency.used-undeclared',
      'evidence-applicability',
      'hotspot',
      'large-file',
      'security.export-route',
      'security.sql-input',
    ]);
    expect(STARTER_PROBLEM_RULES.filter((rule) => rule.section === 'documents').length).toBe(4);
    expect(STARTER_PROBLEM_RULES.filter((rule) => rule.section === 'wiki').length).toBe(6);
    for (const rule of STARTER_PROBLEM_RULES) if (rule.section !== 'wiki') expect(rule.action).toBe('task');
  });

  });
