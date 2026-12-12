/**
 * The structural surface gate (ALX-3693, ALX-3698): one operation registry builds the
 * Commander tree, the Hono routes, the OpenAPI document, the discovery record and the
 * plugin protocol over stdio, and every one of them answers exactly the registry.
 *
 * The cases read the product's own registry and its own adapters — no fixture registry
 * — so a surface that drifts from the registry fails here, and each case plants one
 * bypass to prove the gate refuses what it claims to refuse: a second route, a missing
 * command, a discovery record that states another input, a command word the closed list
 * does not hold, a plugin message outside the registry, and a wire body the operation's
 * own schema refuses.
 */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Hono } from 'hono';
import { Command } from 'commander';
import { z } from 'zod';
import { operationError } from '../src/operations/contract.js';
import { operations, describeOperation } from '../src/operations/registry.js';
import { configureOperationCommands } from '../src/product/graph-cli.js';
import { mountOperations } from '../src/server/operations.js';
import { receivePluginOperation } from '../src/plugin/stdio-operations.js';
import { bindingViolations, readBindings, type BindingFile } from '../scripts/check/architecture/bindings.js';
import {
  attemptScope, builtCommandViolations, builtRouteViolations, builtSurfaceOf, commandSource, commandSourceViolations,
  describeViolations, LIFECYCLE_MESSAGES, openApiViolations, pluginScope, pluginSource, pluginSurfaceViolations,
  publishedScope, registryTableViolations, routeSourceViolations, scopePermissionViolations, SERVICE_COMMANDS, surfaceImportViolations,
  SERVICE_ROUTES, sourceRoutes, visibleOf, wireViolations, type BuiltSurface,
} from '../scripts/check/architecture/surfaces.js';
import { repositoryRoot } from '../scripts/check/architecture/sources.js';

const root = repositoryRoot();

/** One context's REST surface, built from the product's own adapter. */
async function builtSurface(scope = publishedScope()): Promise<{ app: Hono; built: BuiltSurface }> {
  const app = new Hono();
  mountOperations(app, scope);
  return { app, built: await builtSurfaceOf(app) };
}

/** The leaves the product's own Commander builder makes for one audience. */
function commanderLeaves(audience: 'published' | 'attempt'): string[][] {
  const previous = process.env.MADARCH_RUN_TOKEN;
  if (audience === 'attempt') process.env.MADARCH_RUN_TOKEN = 'test-attempt';
  else delete process.env.MADARCH_RUN_TOKEN;
  try {
    const program = new Command();
    const groups = [...new Set(operations
      .filter((entry) => entry.command !== undefined && (entry.audiences.includes(audience) || entry.audiences.includes('local')))
      .map((entry) => entry.command![0]!))].sort();
    for (const group of groups) configureOperationCommands(program.command(group), group, () => {}, [group]);
    const leaves: string[][] = [];
    const walk = (command: Command, path: string[]): void => {
      if (command.commands.length === 0) { leaves.push(path); return; }
      for (const child of command.commands) walk(child, [...path, child.name()]);
    };
    for (const group of program.commands) walk(group, [group.name()]);
    return leaves;
  } finally {
    if (previous === undefined) delete process.env.MADARCH_RUN_TOKEN;
    else process.env.MADARCH_RUN_TOKEN = previous;
  }
}

test('one command and one route per operation in every built surface', async () => {
  expect(registryTableViolations(operations)).toEqual([]);
  expect(scopePermissionViolations(root)).toEqual([]);
  const scope = publishedScope();
  const { built } = await builtSurface(scope);
  // The counts say the gate reads a real tree rather than an empty one.
  expect(visibleOf(operations, scope).length).toBeGreaterThan(20);
  expect(built.routes.length).toBeGreaterThan(20);
  expect(built.openapi.length).toBeGreaterThan(20);
  expect(built.described.length).toBeGreaterThan(20);
  expect(builtCommandViolations(operations, commanderLeaves('published'), 'published')).toEqual([]);
  expect(builtCommandViolations(operations, commanderLeaves('attempt'), 'attempt')).toEqual([]);
  expect(builtRouteViolations(operations, scope, built)).toEqual([]);
  expect(openApiViolations(operations, scope, built)).toEqual([]);
  expect(describeViolations(operations, scope, built)).toEqual([]);

  // Every operation's route is one route of the app, and the app answers no other.
  const ids = built.routes.map((route) => `${route.method} ${route.path}`).filter((key) => key !== 'GET /api/openapi.json');
  expect(ids.length).toBe(new Set(ids).size);
  const attempt = await builtSurface(attemptScope());
  expect(builtRouteViolations(operations, attemptScope(), attempt.built)).toEqual([]);
  expect(openApiViolations(operations, attemptScope(), attempt.built)).toEqual([]);
  expect(describeViolations(operations, attemptScope(), attempt.built)).toEqual([]);
});

test('a second route, a missing route, a wrong OpenAPI entry and a drifted discovery record are refused', async () => {
  const scope = publishedScope();
  const { built } = await builtSurface(scope);
  const extra = { ...built, routes: [...built.routes, { method: 'GET', path: '/api/second-surface' }] };
  expect(builtRouteViolations(operations, scope, extra).map((finding) => finding.symbol)).toContain(
    'the published app answers GET /api/second-surface, and the registry allows no such route');
  const [first] = built.routes;
  const missing = { ...built, routes: built.routes.filter((route) => route !== first) };
  expect(builtRouteViolations(operations, scope, missing).map((finding) => finding.symbol)).toContain(
    `the published app answers no ${first!.method} ${first!.path}`);

  const invented = { ...built, openapi: [...built.openapi, { ...built.openapi[0]!, method: 'get', path: '/api/invented', operationId: 'invented.operation' }] };
  expect(openApiViolations(operations, scope, invented).map((finding) => finding.symbol)).toContain(
    'the OpenAPI document names invented.operation, which the registry does not hold');
  const absent = { ...built, openapi: built.openapi.slice(1) };
  expect(openApiViolations(operations, scope, absent).length).toBe(1);

  const dropped = { ...built, described: built.described.slice(1) };
  expect(describeViolations(operations, scope, dropped).map((finding) => finding.symbol).some((symbol) => symbol?.includes('lists'))).toBe(true);
  const drifted = {
    ...built,
    described: built.described.map((record) => record['id'] === 'graph.search'
      ? { ...record, help: 'A second contract' } : record),
  };
  expect(describeViolations(operations, scope, drifted).map((finding) => finding.symbol).some((symbol) => symbol?.includes('differs from the operation'))).toBe(true);
  const unknown = { ...built, described: [...built.described, { id: 'invented.operation' }] };
  expect(describeViolations(operations, scope, unknown).map((finding) => finding.symbol)).toContain(
    'the published discovery record lists invented.operation, which the registry does not allow in this context');

  // The command line: an extra command and a forgotten one are both refusals.
  const leaves = commanderLeaves('published');
  expect(builtCommandViolations(operations, [...leaves, ['graph', 'invented']], 'published').map((finding) => finding.symbol)).toContain(
    'the published command line answers "graph invented", and the registry allows no such command');
  expect(builtCommandViolations(operations, leaves.slice(1), 'published').length).toBe(1);
});

test('a command or a route outside the registry is refused at the source', () => {
  const groups = [...new Set(operations.flatMap((entry) => (entry.command === undefined ? [] : [entry.command[0]!])))].sort();
  const source = commandSource(root);
  expect(commandSourceViolations(source, groups)).toEqual([]);
  expect(source.groupsFromRegistry).toBe(true);
  expect(source.commands).toContain('graph');
  expect(source.commands).toContain('init');

  const planted = commandSourceViolations({ ...source, commands: [...source.commands, 'serve'] }, groups);
  expect(planted.map((finding) => finding.symbol)).toEqual(['the command line answers "serve", which is neither a registry group nor a service command']);
  expect(commandSourceViolations({ ...source, commands: source.commands.filter((entry) => entry !== 'work') }, groups)
    .map((finding) => finding.symbol)).toEqual(['the registry\'s group "work" has no command on the command line']);
  expect(commandSourceViolations({ ...source, registrations: [...source.registrations, { call: 'alias', name: 'g', line: 1 }] }, groups)
    .map((finding) => finding.symbol)).toEqual(['the command "g" has an alias, and a command has one name']);
  expect(commandSourceViolations({ ...source, dispatched: [{ word: 'serve', line: 1 }] }, groups)
    .map((finding) => finding.symbol)).toEqual(['the command line dispatches "serve" before the registry']);

  const operationRoutes = operations
    .filter((entry): entry is typeof entry & { method: string; path: string } => entry.method !== undefined && entry.path !== undefined)
    .map((entry) => ({ method: entry.method, path: entry.path }));
  const real = sourceRoutes(root);
  expect(real.length).toBeGreaterThan(20);
  expect(routeSourceViolations(real, operationRoutes)).toEqual([]);
  expect(routeSourceViolations([{ file: 'src/server/http.ts', line: 1, app: 'api', call: 'get', methods: ['GET'], path: '/api/second', written: 'GET /api/second' }], operationRoutes)
    .map((finding) => finding.symbol)).toEqual(['the route GET /api/second is neither a registry route nor a named service address']);
  const twin = operationRoutes[0]!;
  expect(routeSourceViolations([{ file: 'src/server/http.ts', line: 1, app: 'api', call: 'get', methods: [twin.method], path: twin.path, written: `${twin.method} ${twin.path}` }], operationRoutes)
    .map((finding) => finding.symbol)).toEqual([`the route ${twin.method} ${twin.path} is registered by hand and by the registry`]);
  expect(routeSourceViolations([{ file: 'src/server/http.ts', line: 1, app: 'api', call: 'get', methods: [], path: '/api/unknown', written: '<computed>' }], operationRoutes))
    .toHaveLength(1);
  // The service list is the product's own: a service address passes, and so does a home address of the home's list.
  const service = SERVICE_ROUTES[0]!;
  expect(routeSourceViolations([{ file: 'src/server/http.ts', line: 1, app: 'api', call: 'get', methods: [service.method === '*' ? 'GET' : service.method], path: service.path, written: `GET ${service.path}` }], operationRoutes)).toEqual([]);
  expect(SERVICE_COMMANDS.length).toBeGreaterThan(10);
  expect(surfaceImportViolations(root)).toEqual([]);

  // The command line and the wiki read a product through its operations: an import of the store or of the graph is
  // a surface answering from the process it runs in.
  const boundary = fixture({
    'src/product/cli.ts': "import { open } from '../adapters/database-owner.js';\nexport const start = open;\n",
    'src/product/graph-cli.ts': "import { write } from '../graph/write.js';\nexport const run = write;\n",
    'wiki/app/src/page.tsx': "import { read } from '../../../src/graph/shared-reads.js';\nexport const Page = () => <div>{String(read)}</div>;\n",
  });
  expect(surfaceImportViolations(boundary).map((finding) => [finding.file, finding.symbol])).toEqual([
    ['src/product/cli.ts', 'the command line imports src/adapters/database-owner.ts: a surface reads a product through its operations, never through the store or the graph'],
    ['src/product/graph-cli.ts', 'the command line imports src/graph/write.ts: a surface reads a product through its operations, never through the store or the graph'],
    ['wiki/app/src/page.tsx', 'the wiki imports src/graph/shared-reads.ts: a surface reads a product through its operations, never through the store or the graph'],
  ]);
});

test('the stdio adapter and madarch plugin answer only registry operations', async () => {
  const scope = pluginScope();
  const visible = visibleOf(operations, scope).map((entry) => entry.id);
  const source = pluginSource(root);
  expect(pluginSurfaceViolations(operations, source, visible, visible)).toEqual([]);
  expect(source.registersFromRegistry).toBe(true);
  expect(source.parserSites).toEqual([]);
  // The protocol's own messages are the lifecycle list, and the parameterised `pause|resume|stop` helper resolves to them.
  for (const method of source.protocolMethods.map((entry) => entry.method)) expect(LIFECYCLE_MESSAGES).toContain(method);

  const list = await receivePluginOperation({ jsonrpc: '2.0', id: 1, method: 'operations.list', params: { unitId: 'unit', input: {} } }, () => scope);
  const announced = ((list['result'] as { data?: { id?: string }[] }).data ?? []).map((entry) => String(entry.id));
  expect(announced.sort()).toEqual([...visible].sort());
  // A retired applied method is refused; an applied registry operation is dispatched.
  const retired = await receivePluginOperation({ jsonrpc: '2.0', id: 2, method: 'putEntity', params: { unitId: 'unit', input: {} } }, () => scope);
  expect((retired['error'] as { data?: { error?: { code?: string } } }).data?.error?.code).toBe('OPERATION_UNAVAILABLE');
  // An applied registry operation is dispatched over the same door: the graph read answers the host's stub.
  const granting = {
    ...scope,
    plugin: {
      unitId: 'unit', active: () => true, finalReconciliation: false,
      graph: { value: async () => 'the answer' },
      rights: { graph: true, graphReads: ['value'] },
    },
  } as unknown as typeof scope;
  const applied = await receivePluginOperation(
    { jsonrpc: '2.0', id: 3, method: 'graph.value', params: { unitId: 'unit', input: { kind: 'code.file', key: { path: 'a.sql' }, field: 'content' } } },
    () => granting,
  );
  expect(applied['result']).toEqual({ value: 'the answer' });

  expect(pluginSurfaceViolations(operations, source, [...announced, 'putEntity'], visible).map((finding) => finding.symbol))
    .toContain('the stdio adapter announces putEntity, which the registry does not allow in a plugin context');
  expect(pluginSurfaceViolations(operations, { ...source, protocolMethods: [{ method: 'facts.legacy', line: 1 }] }, announced, visible)
    .map((finding) => finding.symbol)).toContain('the plugin protocol states the message "facts.legacy", which is neither a lifecycle message nor a registry operation');
  expect(pluginSurfaceViolations(operations, { ...source, manualMethods: [{ method: 'putEntity', line: 1 }] }, announced, visible)
    .map((finding) => finding.symbol)).toContain('the stdio adapter registers the applied method "putEntity" by hand, and an applied method is a registry operation');
  expect(pluginSurfaceViolations(operations, { ...source, parserSites: [{ what: 'the import commander', line: 1 }] }, announced, visible)
    .map((finding) => finding.symbol)).toContain('the import commander parses the command line itself, and the plugin\'s commands are Commander commands of the registry');
  expect(pluginSurfaceViolations(operations, { ...source, registersFromRegistry: false }, announced, visible)
    .map((finding) => finding.symbol)).toContain('the stdio adapter does not build its applied methods from the registry\'s stdio operations');
});

test('real wire answers and refusals pass the operation\'s own Zod schemas', async () => {
  const scope = publishedScope();
  const { app } = await builtSurface(scope);
  const answers: { id: string; status: number; body: unknown }[] = [];
  const list = await app.request('/api/operations');
  answers.push({ id: 'operations.list', status: list.status, body: await list.json() });
  const one = await app.request('/api/operations/graph.search');
  answers.push({ id: 'operations.describe', status: one.status, body: await one.json() });
  const read = await app.request('/api/graph/search?query=gate');
  answers.push({ id: 'graph.search', status: read.status, body: await read.json() });
  const lookup = await app.request('/api/graph/entities:lookup', {
    method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: '{}',
  });
  answers.push({ id: 'graph.show', status: lookup.status, body: await lookup.json() });
  expect(wireViolations(operations, answers)).toEqual([]);
  // The success and the refusal are both the schemas' own: the registry's output accepts the record, and the one
  // operation error accepts the refusal with a code the operation declares.
  const search = operations.find((entry) => entry.id === 'graph.search')!;
  const refusal = operationError.parse(answers[2]!.body);
  expect(search.errors).toContain(refusal.error.code);
  expect((answers[0]!.body as { data?: unknown[] }).data?.length).toBe(visibleOf(operations, scope).length);

  // A body the schema refuses, and a refusal whose code the operation never declares, are both refused.
  const wrongOutput = [{ id: 'operations.list', status: 200, body: { data: 'not a list' } }];
  expect(wireViolations(operations, wrongOutput)).toHaveLength(1);
  const undeclared = [{ id: 'graph.search', status: 422, body: { error: { ...refusal.error, code: 'WORK_REFUSED' } } }];
  expect(wireViolations(operations, undeclared).map((finding) => finding.symbol))
    .toContain('the refusal of graph.search carries WORK_REFUSED, which the operation does not declare');
  const malformed = [{ id: 'graph.search', status: 500, body: { message: 'a bare message' } }];
  expect(wireViolations(operations, malformed).map((finding) => finding.symbol)).toContain('the refusal of graph.search does not pass the one operation error');
});

/** A fixture tree: a source module and a test folder, for the binding cases. */
function fixture(files: Readonly<Record<string, string>>): string {
  const home = mkdtempSync(join(tmpdir(), 'madarch-bindings-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  }
  return home;
}

const binding = (rule: string, symbol: string, file: string, name: string) => ({ rule, symbol, test: { file, name } });

test('a surface rule without a binding, a missing symbol, a missing case and a test outside the run set are refused', () => {
  // The product's own bindings are honest: every surface rule is bound, and every bound case runs.
  expect(bindingViolations(root)).toEqual([]);
  const real = readBindings(root);
  expect(real.refusal).toBeUndefined();
  expect(real.rules.length).toBeGreaterThan(5);

  const home = fixture({
    'src/example.ts': 'export const stated = (): string => "the rule";\n',
    'test/example.test.ts': [
      "import { test } from 'bun:test';",
      "test('the case that proves it', () => {});",
      "test.skip('the case that is skipped', () => {});",
      '',
    ].join('\n'),
    'scripts/not-a-test.ts': 'export const nothing = 1;\n',
  });
  try {
    const rules = ['one-operation-surface', 'operation-bindings'];
    const clean: BindingFile = { rules: [
      binding('one-operation-surface', 'src/example.ts#stated', 'test/example.test.ts', 'the case that proves it'),
      binding('operation-bindings', 'src/example.ts#stated', 'test/example.test.ts', 'the case that proves it'),
    ], refusal: undefined };
    expect(bindingViolations(home, clean, rules)).toEqual([]);

    const unbound: BindingFile = { rules: [clean.rules[0]!], refusal: undefined };
    expect(bindingViolations(home, unbound, rules).map((finding) => finding.symbol))
      .toEqual(['operation-bindings: the rule is bound to neither a symbol nor a test']);

    const unknownRule: BindingFile = { rules: [...clean.rules, binding('invented-rule', 'src/example.ts#stated', 'test/example.test.ts', 'the case that proves it')], refusal: undefined };
    expect(bindingViolations(home, unknownRule, rules).map((finding) => finding.symbol))
      .toEqual(['invented-rule: the binding names a rule that does not exist']);

    const noSymbol: BindingFile = { rules: [binding('one-operation-surface', 'src/example.ts#missing', 'test/example.test.ts', 'the case that proves it'), clean.rules[1]!], refusal: undefined };
    expect(bindingViolations(home, noSymbol, rules).map((finding) => finding.symbol))
      .toEqual(['one-operation-surface: src/example.ts exports no missing']);

    const noFile: BindingFile = { rules: [binding('one-operation-surface', 'src/absent.ts#stated', 'test/example.test.ts', 'the case that proves it'), clean.rules[1]!], refusal: undefined };
    expect(bindingViolations(home, noFile, rules).map((finding) => finding.symbol))
      .toEqual(['one-operation-surface: src/absent.ts exports no stated']);

    const outsideRun: BindingFile = { rules: [binding('one-operation-surface', 'src/example.ts#stated', 'scripts/not-a-test.ts', 'the case that proves it'), clean.rules[1]!], refusal: undefined };
    expect(bindingViolations(home, outsideRun, rules).map((finding) => finding.symbol))
      .toEqual(['one-operation-surface: scripts/not-a-test.ts is not a test file the run selects']);

    const noCase: BindingFile = { rules: [binding('one-operation-surface', 'src/example.ts#stated', 'test/example.test.ts', 'a case nobody wrote'), clean.rules[1]!], refusal: undefined };
    expect(bindingViolations(home, noCase, rules).map((finding) => finding.symbol))
      .toEqual(['one-operation-surface: test/example.test.ts holds no case "a case nobody wrote"']);

    const skipped: BindingFile = { rules: [binding('one-operation-surface', 'src/example.ts#stated', 'test/example.test.ts', 'the case that is skipped'), clean.rules[1]!], refusal: undefined };
    expect(bindingViolations(home, skipped, rules).map((finding) => finding.symbol))
      .toEqual(['one-operation-surface: the case "the case that is skipped" in test/example.test.ts is skipped or todo']);

    const unreadable: BindingFile = { rules: [], refusal: '.architecture/operation-bindings.json:1: the bindings cannot be read' };
    expect(bindingViolations(home, unreadable, rules)).toHaveLength(1);
    expect(bindingViolations(home, unreadable, rules)[0]!.rule).toBe('operation-bindings');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the discovery record states the schema the dispatcher validates, with its defaults and machine codes', () => {
  const scope = publishedScope();
  for (const entry of visibleOf(operations, scope)) {
    const record = describeOperation(entry, scope) as Record<string, unknown>;
    expect(record['input']).toEqual(entry.inputDescription(scope));
    expect(record['output']).toEqual(JSON.parse(JSON.stringify(z.toJSONSchema(entry.output))));
    expect(record['error']).toEqual(JSON.parse(JSON.stringify(z.toJSONSchema(operationError))));
    expect(record['errors']).toEqual([...entry.errors]);
  }
  // A default the schema states is a default the record states: `plugin.check` reads `units` as an empty list.
  const check = operations.find((entry) => entry.id === 'plugin.check')!;
  const units = (check.inputDescription() as { properties?: Record<string, { default?: unknown }> }).properties?.['units'];
  expect(units?.default).toEqual([]);
  // A path parameter is required in the record, and the route states it as a path parameter of its own.
  const show = operations.find((entry) => entry.id === 'graph.show')!;
  expect((show.inputDescription() as { required?: string[] }).required).toContain('targets');
});
