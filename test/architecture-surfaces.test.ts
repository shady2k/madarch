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
import { z } from 'zod';
import { operationError } from '../src/operations/contract.js';
import { operations, describeOperation } from '../src/operations/registry.js';
import { mountOperations } from '../src/server/operations.js';
import { createHttpAccess } from '../src/server/browser-authorization.js';
import { browserAuthorization } from '../src/adapters/browser-authorization.js';
import { prepareBrowserAuthorization } from '../src/adapters/schemas/browser-authorization.js';
import { issueCliToken } from './browser-session.js';
import { startAgentGraph } from '../src/fill/attempt-api.js';
import { sharedGraphRead } from '../src/graph/shared-reads.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { createDraft } from '../src/product/draft.js';
import { homeKind } from '../src/product/manifest/kinds.js';
import { createTestDatabaseOwner } from './test-database.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { PluginHost } from '../src/plugin/host.js';
import { PROTOCOL_VERSION } from '../src/plugin/protocol.js';
import { probePluginSandbox } from '../src/plugin/sandbox-probe.js';
import { bindingViolations, readBindings, type BindingFile } from '../scripts/check/architecture/bindings.js';
import {
  attemptReadAudienceViolations, builtCommandViolations, builtRouteViolations, builtSurfaceOf, commanderLeaves, commandSource, commandSourceViolations,
  describeViolations, openApiViolations, pluginScope, pluginSource, pluginSurfaceViolations,
  publishedHandler, publishedScope, registryTableViolations, surfaceViolations, routeSourceViolations, SERVICE_COMMANDS, surfaceImportViolations,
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

test('one command and one route per operation in every built surface', async () => {
  expect(await surfaceViolations(root)).toEqual([]);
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

  const duplicate = { ...built, routes: [...built.routes, { method: 'GET', path: '/api/graph/search' }] };
  expect(builtRouteViolations(operations, scope, duplicate).map(finding => finding.symbol))
    .toContain('the published app registers GET /api/graph/search 2 times');
  const statusWrite = { ...built, routes: [...built.routes, { method: 'POST', path: '/api/status' }] };
  expect(builtRouteViolations(operations, scope, statusWrite)).toHaveLength(1);

  const missingCommand = operations.map(entry => {
    if (entry.id !== 'graph.search') return entry;
    const { command, ...withoutCommand } = entry;
    return withoutCommand;
  });
  expect(registryTableViolations(missingCommand).map(finding => finding.symbol))
    .toContain('graph.search must declare one HTTP method, path and command');

  const missingInput = { ...built, openapi: built.openapi.map(entry => {
    if (entry.operationId === 'graph.search') return { ...entry, parameters: [] };
    if (entry.operationId === 'graph.show') return { ...entry, bodySchema: undefined, bodyRequired: undefined };
    return entry;
  }) };
  expect(openApiViolations(operations, scope, missingInput).map(finding => finding.symbol)).toEqual([
    'the OpenAPI parameters of graph.search differ from the operation input',
    'the OpenAPI body of graph.show differs from the operation input',
  ]);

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
  const repeated = { ...built, described: [...built.described, built.described[0]!] };
  expect(describeViolations(operations, scope, repeated).map(finding => finding.symbol))
    .toContain(`the published discovery record lists ${String(built.described[0]!['id'])} 2 times`);
  const unknown = { ...built, described: [...built.described, { id: 'invented.operation' }] };
  expect(describeViolations(operations, scope, unknown).map((finding) => finding.symbol)).toContain(
    'the published discovery record lists invented.operation, which the registry does not allow in this context');

  // The command line: an extra command and a forgotten one are both refusals.
  const leaves = commanderLeaves('published');
  expect(builtCommandViolations(operations, [...leaves, ['graph', 'invented']], 'published').map((finding) => finding.symbol)).toContain(
    'the published command line answers "graph invented", and the registry allows no such command');
  expect(builtCommandViolations(operations, leaves.filter(leaf => leaf.join(' ') !== 'graph search'), 'published')).toHaveLength(1);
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
  const apiServiceRoute = (method: string, path: string) => ({
    file: 'src/server/http.ts', line: 1, app: 'api' as const, call: method.toLowerCase(), methods: [method], path, written: `${method} ${path}`,
  });
  expect(routeSourceViolations([apiServiceRoute('GET', '/api/status')], operationRoutes)).toEqual([]);
  const preLoginRoutes = SERVICE_ROUTES.filter((route) => route.access === 'pre-login');
  expect(preLoginRoutes.map(({ method, path }) => `${method} ${path}`)).toEqual(expect.arrayContaining([
    'POST /api/pairing/requests', 'POST /api/pairing/claim',
  ]));
  for (const { method, path } of preLoginRoutes) {
    expect(routeSourceViolations([apiServiceRoute(method, path)], operationRoutes).map(({ symbol }) => symbol))
      .toEqual([`the route ${method} ${path} is neither a registry route nor a named service address`]);
  }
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

const sandbox = await probePluginSandbox();
test.skipIf(sandbox.state !== 'confined' && process.env.MADARCH_SANDBOX_REQUIRED !== '1')(
  'the stdio adapter and madarch plugin answer only registry operations', async () => {
    expect(sandbox.state, sandbox.reason).toBe('confined');
    const home = fixture({
      'plugin.json': JSON.stringify({
        name: 'operation-probe', version: '1.0.0', entry: 'main.ts',
        runtime: { name: 'bun', version: Bun.version }, description: 'Registry discovery probe.',
        produces: [{ kind: 'example', fields: '*', reads: [] }],
      }),
      'contract.json': JSON.stringify({
        id: 'operation-probe', version: '1.0.0', rights: { network: 'none' },
        outputs: { vertices: [], edges: [] },
      }),
      'main.ts': `
import { createInterface } from 'node:readline';
const send = frame => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }));
send({ id: 'hello', method: 'introduce', params: {
  name: 'operation-probe', version: '1.0.0', protocol: ${JSON.stringify(PROTOCOL_VERSION)},
  rights: { network: 'none' }, limits: { maxParallelUnits: 1 },
  outputs: { vertices: [], edges: [] },
} });
let unit;
let unitId;
let list;
let refusal;
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.method === 'unit') {
    unit = frame.id;
    unitId = frame.params.unit.unitId;
    const params = { unitId, input: {} };
    send({ id: 'list', method: 'operations.list', params });
    send({ id: 'unknown', method: 'putEntity', params });
  }
  if (frame.id === 'list') list = frame.result;
  if (frame.id === 'unknown') refusal = frame.error?.data;
  if (list && refusal) {
    send({ id: unit, result: { unitId, end: { state: 'partial', cause: JSON.stringify({
      names: list.data.map(entry => entry.id), code: refusal.error.code,
    }) } } });
    list = refusal = undefined;
  }
}
`,
    });
    const host = new PluginHost({ pluginFolder: home, repository: home, workRoot: join(home, 'work'), trust: 'validation' });
    try {
      const session = await host.open();
      const outcome = await session.runUnit({ unitId: 'probe', kind: 'example', key: { id: 'fixture' } });
      expect(outcome.state).toBe('extracted');
      if (outcome.state !== 'extracted' || outcome.result.end.state !== 'partial') throw new Error(JSON.stringify(outcome));
      const result = JSON.parse(outcome.result.end.cause) as { names: string[]; code: string };
      expect(result.code).toBe('OPERATION_UNAVAILABLE');
      const visible = visibleOf(operations, pluginScope()).map(entry => entry.id);
      const source = pluginSource(root);
      expect(pluginSurfaceViolations(operations, source, result.names, visible)).toEqual([]);
      expect(pluginSurfaceViolations(operations, source, [...result.names, 'operations.list'], visible).map(finding => finding.symbol))
        .toContain('the stdio adapter announces operations.list 2 times');
    } finally {
      await host.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test('real wire answers and refusals pass the operation\'s own Zod schemas', async () => {
  const home = fixture({});
  const draft = createDraft({ home, name: 'wire', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  const checked = validateProductManifests(draft.folder);
  if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
  const validated = checked.value;
  const declared = writeContractOf(validated.manifest);
  const system = (kind: { name: string }) => kind.name.startsWith('system.') || kind.name.startsWith('manifest.');
  const homeName = homeKind(validated.manifest)?.name;
  const contract = {
    ...declared, vertex: declared.vertex.filter(kind => system(kind) || kind.name === homeName),
    edge: declared.edge.filter(system),
  };
  const catalogue = validated.vertices.find(vertex => vertex.kind === 'manifest.catalogue')!;
  const repository = validated.vertices.find(vertex => vertex.kind === 'manifest.kind' && vertex.key['name'] === 'code.repository')!;
  const digests = new Set([catalogue, repository].flatMap(vertex => vertex.evidence?.map(entry => entry.target.key.digest) ?? []));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(owner, {
      ...validated, vertices: [catalogue, repository], edges: [], templates: [], starterValues: [],
      snapshots: validated.snapshots.filter(snapshot => digests.has(snapshot.key.digest)),
    }, contract);
    const source = { owner, folder: draft.folder };
    const read = sharedGraphRead(source);
    const handler = publishedHandler(publishedScope(async () => read.validated));
    const authorization = browserAuthorization(await prepareBrowserAuthorization(home));
    const access = createHttpAccess({ authorization, appFolder: undefined, daemonToken: undefined });
    const server = Bun.serve({
      port: 0, hostname: '127.0.0.1',
      // This standalone fixture mounts only registered operations; it has no products-home listing.
      fetch: request => new URL(request.url).pathname === '/api/products'
        ? new Response(null, { status: 404 })
        : access.fetch(request, handler),
    });
    const attempt = startAgentGraph(source, { runId: 'wire-run', unitId: 'wire-unit' });
    const search = operations.find(entry => entry.id === 'graph.search')!;
    try {
      const good = { query: 'repository', includeCatalogue: true, kinds: ['catalogue'] };
      const bad = { ...good, limit: 51 };
      const url = new URL('/api/graph/search', server.url);
      url.search = new URLSearchParams({ query: good.query, includeCatalogue: 'true', kinds: 'catalogue' }).toString();
      expect((await fetch(url)).status).toBe(401);
      const token = await issueCliToken(server.url.origin, home);
      const headers = { authorization: `Bearer ${token}` };
      const ok = await fetch(url, { headers });
      url.searchParams.set('limit', '51');
      const refused = await fetch(url, { headers });
      const success = await ok.json();
      const error = await refused.json();
      expect(ok.status, JSON.stringify(success)).toBe(200);
      expect(refused.status).toBe(400);
      expect(search.output.parse(success)).toMatchObject({ data: { hits: expect.arrayContaining([expect.objectContaining({ kind: 'catalogue' })]) } });
      expect(operationError.parse(error).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/limit' });

      {
        const env = { ...process.env, MADARCH_API_URL: server.url.origin, MADARCH_RUN_TOKEN: undefined, MADARCH_TOKEN: token };
        const cli = async (args: string[], input?: object) => {
          const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...args, '--json'], {
            cwd: root, env, stdin: input === undefined ? 'ignore' : new Blob([JSON.stringify(input)]), stdout: 'pipe', stderr: 'pipe',
          });
          const [exit, output, diagnostic] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
          if (output.trim() === '') throw new Error(diagnostic);
          return { exit, body: JSON.parse(output) as unknown };
        };
        const passed = await cli(['graph', 'search', '--stdin'], good);
        const failed = await cli(['graph', 'search', '--stdin'], bad);
        expect(passed.exit, JSON.stringify(passed.body)).toBe(0);
        expect(failed.exit).toBe(2);
        expect(search.output.parse(passed.body)).toMatchObject({ data: (success as { data: unknown }).data });
        expect(operationError.parse(failed.body).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/limit' });
        const description = await cli(['describe']);
        const scope = publishedScope();
        expect(description.exit).toBe(0);
        expect(description.body).toMatchObject({ data: visibleOf(operations, scope).map(entry => ({ id: entry.id })) });
      }
      const scoped = await fetch(attempt.endpoint.url + search.path! + '?query=repository', {
        headers: { authorization: `Bearer ${attempt.endpoint.token}` },
      });
      expect(scoped.status).toBe(404);
      expect(wireViolations(operations, [
        { id: search.id, status: ok.status, body: success },
        { id: search.id, status: refused.status, body: error },
      ])).toEqual([]);
      expect(wireViolations(operations, [{ id: search.id, status: 200, body: {} }])).toHaveLength(1);
    } finally {
      await attempt.close();
      await server.stop(true);
      await authorization.close();
    }
  } finally {
    await owner.close();
    rmSync(home, { recursive: true, force: true });
  }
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
      "test.skipIf(true)('the case that is skipped', () => {});",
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

test('the gate rejects putting a retired graph operation back in the attempt audience', () => {
  expect(attemptReadAudienceViolations(operations)).toEqual([]);
  const drifted = operations.map(entry => entry.id === 'graph.search'
    ? { ...entry, audiences: [...entry.audiences, 'attempt' as const] } : entry);
  expect(attemptReadAudienceViolations(drifted).map(finding => finding.symbol)).toEqual([
    'graph.search must not be offered to a fill attempt',
  ]);
});

test('the gate rejects live fact writes and finalization even with attempt read permission', () => {
  const question = operations.find(entry => entry.id === 'fill.unit.open-question')!;
  for (const verb of ['put-entities', 'put-relations', 'retract-facts', 'finish']) {
    const id = 'fill.unit.' + verb;
    const drifted = [...operations, { ...question, id, permission: 'read' as const }];
    expect(attemptReadAudienceViolations(drifted).map(finding => finding.symbol))
      .toEqual([id + ' must not submit facts or finalize a fill attempt']);
  }
});
