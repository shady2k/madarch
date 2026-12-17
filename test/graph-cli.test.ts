import { fixtureCliToken, serveCliFixture } from './cli-credential.js';
import { Hono } from 'hono';
import { Command } from 'commander';
import { mountOperations, operationResponse } from '../src/server/operations.js';
import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { openFillRunQueue } from '../src/fill/run-jobs.js';
import { startFillRunHttp } from '../src/fill/attempt-listener.js';
import { declareFileTextQueue } from '../src/knowledge/file-texts.js';
import { productGraphRead } from '../src/knowledge/product-graph-read.js';
import { main } from '../src/product/cli.js';
import { configureOperationCommands } from '../src/product/graph-cli.js';
import { operations as registry, describeOperation } from '../src/operations/registry.js';
import { operationPath } from '../src/operations/http-values.js';
import { failure, type OperationContext } from '../src/operations/contract.js';
import { createDraft } from '../src/product/draft.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

async function runGraph(
  args: readonly string[], folder?: string, invoke = (words: readonly string[]) => main(['graph', ...words]),
) {
  const cwd = process.cwd();
  const previousToken = process.env.MADARCH_TOKEN;
  if (args.includes('--api-url')) process.env.MADARCH_TOKEN = fixtureCliToken;
  const stdout: string[] = [];
  const stderr: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(value => { stdout.push(String(value) + '\n'); });
  const error = spyOn(console, 'error').mockImplementation(value => { stderr.push(String(value) + '\n'); });
  const writeOut = spyOn(process.stdout, 'write').mockImplementation(value => { stdout.push(String(value)); return true; });
  const writeErr = spyOn(process.stderr, 'write').mockImplementation(value => { stderr.push(String(value)); return true; });
  try {
    if (folder !== undefined) process.chdir(folder);
    const status = await invoke(args);
    return { status, stdout: stdout.join(''), stderr: stderr.join('') };
  } finally {
    if (folder !== undefined) process.chdir(cwd);
    if (previousToken === undefined) delete process.env.MADARCH_TOKEN;
    else process.env.MADARCH_TOKEN = previousToken;
    log.mockRestore();
    error.mockRestore();
    writeOut.mockRestore();
    writeErr.mockRestore();
  }
}

test('graph subcommands and their help are available through the public entry point', async () => {
  for (const command of ['schema', 'search', 'show', 'text']) {
    const help = await runGraph([command, '--help']);
    expect(help.status).toBe(0);
    expect(help.stderr).toBe('');
    expect(help.stdout).toContain(`madarch graph ${command}`);
  }
  expect((await runGraph(['query'])).status).toBe(2);
  expect((await runGraph(['query-text'])).status).toBe(2);
  const missingQuery = await runGraph(['search']);
  expect(missingQuery.status).toBe(2);
  expect(missingQuery.stderr).toContain('query');
});

test('invalid operation paths are refused before resolving a credential', async () => {
  const cases = [
    [['work', 'show', '..'], '/id'],
    [['entity', 'delete', 'doc.term', 'a/b'], '/uid'],
    [['fill', 'show', '.'], '/run'],
    [['fill', 'pause', '   '], '/run'],
    [['fill', 'stop', 'bad\x01run'], '/run'],
  ] as const;
  for (const [args, path] of cases) {
    const result = await runGraph([...args, '--token-file', '/missing', '--json'], undefined, main);
    expect(result.status, args.join(' ')).toBe(2);
    expect(JSON.parse(result.stdout).error).toMatchObject({ code: 'INVALID_ARGUMENT', path });
  }
});

test('path reads and problem reports share the scoped run client', async () => {
  const received: unknown[] = [];
  const run = startFillRunHttp('commander-fixture', 'stage/unit', undefined, async request => {
    const url = new URL(request.url);
    received.push([url.pathname, request.method === 'GET' ? Object.fromEntries(url.searchParams) : await request.json()]);
    return Response.json({ data: 'accepted' });
  });
  const invoke = async (args: readonly string[], input?: unknown) => {
    const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...args], {
      env: { ...process.env, MADARCH_API_URL: run.url, MADARCH_RUN_TOKEN: run.token, MADARCH_RUN_ID: run.runId, MADARCH_UNIT_ID: run.unitId },
      stdin: input === undefined ? 'ignore' : new Blob([JSON.stringify(input)]), stdout: 'pipe', stderr: 'pipe',
    });
    const [code, out, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, out, error };
  };
  const problem = { place: { target: { kind: 'code.file', key: { path: 'docs/a.md' } }, line: 1 }, message: 'The source is unreadable.' };
  try {
    for (const [args, input] of [
      [['grep', 'Orchid', 'docs', '--json'], undefined],
      [['cat', 'docs/a.md:1-2', 'docs/b.md', '--json'], undefined],
      [['fill', 'unit', 'report-problem', '--json', '--stdin'], problem],
    ] as const) {
      expect(await invoke(args, input)).toEqual({ code: 0, out: '{"data":"accepted"}\n', error: '' });
    }
    const finish = await invoke(['fill', 'unit', 'finish', '--json', '--stdin'], { status: 'complete' });
    expect(finish.code).toBe(2);
    expect(finish.out).toBe('');
    expect(finish.error).toContain("unknown command 'finish'");
    expect(received).toEqual([
      ['/api/attempt/source/grep', { text: 'Orchid', path: 'docs' }],
      ['/api/attempt/source/cat', { paths: ['docs/a.md:1-2', 'docs/b.md'] }],
      ['/api/fill-runs/commander-fixture/units/stage%2Funit/report-problem', problem],
    ]);
  } finally {
    await run.close();
  }
});

test('a note rides the response header to standard error and never into the JSON of standard output', async () => {
  // The wrap notice of a fill's limit is beside the answer, not part of it (owner's decision, 2026-12-12, ALX-3869): the
  // answer stays the operation's own data, and the agent reads the words on standard error. A refusal carries it as well,
  // or a turn that spent four fifths of its share and read a path it cannot have would never learn to wrap up (review
  // ALX-3897).
  const words = 'You have spent 850 tokens of this unit’s 1,000-token share (85%). Submit a supported batch now.';
  const meta = { catalogueRevision: 'rev-1', truncated: false };
  const run = startFillRunHttp('note-fixture', 'unit', undefined, async request => await request.text().then(body =>
    body.includes('docs/no.md')
      ? operationResponse({
          isError: true,
          answer: {
            error: {
              code: 'SOURCE_UNAVAILABLE', message: 'File "docs/no.md" is unavailable in this attempt.',
              fixHint: 'List the pinned paths with madarch ls.', retryable: false,
            },
          },
          note: words,
        })
      : operationResponse({ isError: false, answer: { data: { text: 'Alpha\n' }, _meta: meta }, note: words })));
  try {
    const call = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...args], {
        env: { ...process.env, MADARCH_API_URL: run.url, MADARCH_RUN_TOKEN: run.token, MADARCH_RUN_ID: run.runId, MADARCH_UNIT_ID: run.unitId },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [code, out, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { code, out, error };
    };
    const read = await call('cat', 'docs/a.md', '--json');
    expect(read.code).toBe(0);
    expect(JSON.parse(read.out)).toEqual({ data: { text: 'Alpha\n' }, _meta: meta });
    expect(read.error).toBe(`${words}\n`);
    const refused = await call('cat', 'docs/no.md', '--json');
    expect(refused.code).toBe(2);
    expect(JSON.parse(refused.out)).toMatchObject({ error: { code: 'SOURCE_UNAVAILABLE' } });
    expect(refused.out).not.toContain('tokens');
    expect(refused.error).toBe(`${words}\n`);
  } finally {
    await run.close();
  }
});

test('a local graph command refuses a different product with the same folder name', async () => {  const root = mkdtempSync(join(tmpdir(), 'madarch-graph-product-'));
  try {
    const home = join(root, 'products');
    const make = (home: string) => createDraft({ home, name: 'training', template: 'none', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    const registered = make(home);
    const outside = make(join(root, 'other'));
    if (registered.outcome !== 'created' || outside.outcome !== 'created') throw new Error('Expected two valid products');
    const result = await runGraph(['search', 'ledger', '--product', outside.folder, '--home', home, '--json']);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout).error).toMatchObject({ code: 'OPERATION_UNAVAILABLE', path: '/product' });
    const local = await runGraph(['search', 'ledger', '--product', registered.folder, '--home', home, '--json']);
    expect(local.status).toBe(1);
    expect(JSON.parse(local.stdout).error.message).toContain('No madarch daemon');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('every graph and describe operation has one CLI invocation, route, OpenAPI entry and discovery record', async () => {
  const operations = registry.filter(entry => entry.command?.[0] !== 'fill' && entry.method !== undefined);
  const invocation = {
    'graph.schema': [],
    'graph.search': ['ledger'],
    'graph.show': ['00000000-0000-4000-8000-000000000000'],
    'graph.text': ['00000000-0000-4000-8000-000000000000'],
    'operations.list': [],
    'operations.describe': ['graph.search'],
  } as const;
  const entries = operations.filter(entry => entry.audiences.includes('published') && (entry.permission === 'read' || entry.permission === 'discover'));
  const expectedCommands = ['describe', 'graph schema', 'graph search', 'graph show', 'graph text'];
  const commands = new Command();
  for (const name of ['graph', 'describe']) configureOperationCommands(commands.command(name), name, () => {}, [name]);
  expect(commands.commands.flatMap(root => root.commands.length === 0
    ? [root.name()] : root.commands.map(child => [root.name(), child.name()].join(' '))).sort()).toEqual(expectedCommands);
  expect(entries.map(entry => entry.id).sort()).toEqual(Object.keys(invocation).sort());

  const scope: OperationContext = {
    audience: 'published', permissions: ['read', 'discover'],
    read: async () => async () => failure('SOURCE_UNAVAILABLE', 'No graph in this structural test'),
  };
  {
    const audience = 'published' as const;
    const app = new Hono();
    mountOperations(app, { ...scope, audience });
    expect(app.routes.map(route => [route.method, route.path])).toEqual([
      ...entries.map(entry => [entry.method!, entry.path!]), ['GET', '/api/openapi.json'],
    ]);
    const openapi = await (await app.request('/api/openapi.json')).json();
    expect(Object.entries(openapi.paths).flatMap(([path, methods]) =>
      Object.entries(methods as Record<string, { operationId: string }>).map(([method, value]) => [method, path, value.operationId]),
    )).toEqual(entries.map(entry => [entry.method!.toLowerCase(), operationPath(entry.path!, name => `{${name}}`), entry.id]));
    const described = await (await app.request('/api/operations')).json();
    expect(described.data).toEqual(entries.map(entry => describeOperation(entry, { ...scope, audience })));

    const requests: [string, string, boolean][] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        // This fixture stands for a standalone product server; it has no products-home listing.
        if (path === '/api/products') return new Response(null, { status: 404 });
        requests.push([request.method, path, request.headers.get('authorization') === 'Bearer ' + fixtureCliToken]);
        return app.fetch(request);
      },
    });
    try {
      for (const entry of entries) {
        const words = invocation[entry.id as keyof typeof invocation];
        const result = await runGraph([...entry.command!, ...words, '--json', '--api-url', server.url.origin], undefined, main);
        const path = operationPath(entry.path!, () => words[0]!);
        expect(requests.splice(0)).toEqual([[entry.method!, path, true]]);
        const answer = JSON.parse(result.stdout);
        if (entry.permission === 'discover') {
          expect(result.status).toBe(0);
          expect(entry.output.parse(answer)).toEqual(await (await app.request(path)).json());
        } else {
          expect(result.status).toBe(2);
          expect(entry.error.parse(answer).error.code).toBe('SOURCE_UNAVAILABLE');
        }
      }
    } finally { await server.stop(true); }
  }
});

test('attempt discovery exposes path reads and keeps published graph operations closed', async () => {
  const app = new Hono();
  mountOperations(app, { audience: 'attempt', permissions: ['discover', 'read'] });
  const openapi = await (await app.request('/api/openapi.json')).json();
  expect(Object.keys(openapi.paths)).toEqual([
    ...['ls', 'cat', 'grep', 'show'].map(name => `/api/attempt/source/${name}`),
    '/api/operations', '/api/operations/{operationId}',
  ]);
  expect((await app.request('/api/operations/attempt.cat')).status).toBe(200);
  expect((await app.request('/api/graph/search')).status).toBe(404);
  const hidden = await (await app.request('/api/operations/graph.search')).json();
  expect(hidden).toMatchObject({ error: { code: 'OPERATION_UNAVAILABLE' } });
});

test('graph reads a real product store and emits the shared port JSON', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-graph-cli-'));
  const kind = 'sample.entry';
  let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
  let server: ReturnType<typeof serveCliFixture> | undefined;
  try {
    const draft = createDraft({ home, name: 'graph-cli', template: 'none', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const { folder } = draft;
    mkdirSync(join(folder, 'madarch'), { recursive: true });
    writeFolderManifest(folder, `kinds:
  ${kind}:
    source: graph
    origin: person
    title: name
    key: [name]
    fields:
      - { name: name, type: text, producers: [person] }
      - { name: body, type: text, producers: [person] }
`);
    const checked = validateProductManifests(folder);
    if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
    const contract = writeContractOf(checked.value.manifest);
    owner = await createTestDatabaseOwner({ graphContract: contract });
    await publishValidatedManifests(owner, checked.value, contract);
    const target = { kind, key: { name: 'Orchid' } };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...target, producer: 'fixture', producerVersion: '1', lang: 'en', values: { body: 'First line\nSecond line' } }],
        edges: [], removals: [],
      });
    });
    const opened = owner;
    const read = productGraphRead({
      owner: opened,
      folder,
      fileTextQueue: async () => {
        queue ??= await openFillRunQueue(opened);
        await declareFileTextQueue(queue);
        return queue;
      },
    });
    const searched = await read('search_entities', { query: 'Orchid', kinds: [kind] });
    const { uid } = (searched.answer as { data: { hits: { ref: { uid: string } }[] } }).data.hits[0]!.ref;
    const app = new Hono();
    mountOperations(app, { audience: 'published', permissions: ['read', 'discover'], read: async () => read.validated }, error => { throw error; });
    server = serveCliFixture(app.fetch);
    const cli = (args: string[]) => runGraph([...args, '--api-url', server!.url.origin]);
    for (const [args, tool, input] of [
      [['schema', '--kind', kind], 'graph_overview', { kinds: [kind] }],
      [['search', 'Orchid', '--kinds', kind, '--limit', '2', '--mode', 'all'], 'search_entities', { query: 'Orchid', kinds: [kind], limit: 2, mode: 'all' }],
      [['show', uid, '--include', 'fields,evidence'], 'get_entities', { targets: [{ uid }], include: ['fields', 'evidence'] }],
      [['text', uid, '--field', 'body', '--line-start', '2', '--line-end', '2'], 'read_text', { target: { uid }, field: 'body', lineStart: 2, lineEnd: 2 }],
    ] as const) {
      const expected = await read(tool, input);
      expect(expected.isError).toBe(false);
      const found = await cli([...args, '--json']);
      expect(found.status).toBe(0);
      expect(found.stderr).toBe('');
      expect(JSON.parse(found.stdout)).toEqual(expected.answer);
    }
    expect(await cli(['show', uid])).toEqual({ status: 0, stdout: `${uid}  ${kind}  Orchid\n`, stderr: '' });
    expect(await cli(['text', uid])).toEqual({ status: 0, stdout: 'First line\nSecond line', stderr: '' });
    const refused = JSON.parse((await cli(['text', uid, '--field', 'missing', '--json'])).stdout);
    expect(refused.error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/field' });
    expect(refused.error.fixHint).toContain('madarch graph schema');
    const catalogueSearch = await fetch(new URL(`/api/graph/search?query=${kind}&declaredOnly=true&includeCatalogue=true&lang=en`, server.url));
    expect(catalogueSearch.status).toBe(200);
    expect(await catalogueSearch.json()).toMatchObject({
      data: { total: 1, kindCounts: { catalogue: 1 }, hits: [{ kind: 'catalogue', label: kind }] },
    });
    const schema = JSON.parse((await cli(['schema', '--kind', kind, '--json'])).stdout);
    expect(schema.data.kinds[0].kind).toBe(kind);

    for (const args of [
      ['show', '00000000-0000-4000-8000-000000000000', '--json'],
      ['text', uid, '--field', 'body', '--line-start', '2', '--line-end', '1'],
      ['schema', '--kind', 'missing.kind'],
    ]) {
      const result = await cli(args);
      if (args[0] === 'schema') {
        expect(result.status).toBe(0);
        expect(result.stderr).toContain('ignored_arguments');
      } else {
        expect(result.status).toBe(2);
        if (args.includes('--json')) expect(JSON.parse(result.stdout).error.code).toBe('TARGET_UNAVAILABLE');
        else expect(result.stderr).not.toBe('');
      }
    }
  } finally {
    await server?.stop(true);
    await queue?.stop();
    await owner?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test('graph search lists file paths and entities without a guess word', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-graph-list-'));
  let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  let server: ReturnType<typeof serveCliFixture> | undefined;
  try {
    const draft = createDraft({ home, name: 'graph-list', template: 'none', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const { folder } = draft;
    mkdirSync(join(folder, 'madarch'), { recursive: true });
    writeFolderManifest(folder, `kinds:
  sample.entry:
    source: graph
    origin: person
    title: name
    key: [name]
    fields:
      - { name: name, type: text, producers: [person] }
  code.file:
    source: graph
    origin: person
    title: path
    key: [path]
    fields:
      - { name: path, type: text, producers: [person] }
`);
    const checked = validateProductManifests(folder);
    if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
    const contract = writeContractOf(checked.value.manifest);
    owner = await createTestDatabaseOwner({ graphContract: contract });
    await publishValidatedManifests(owner, checked.value, contract);
    const producer = { producer: 'fixture', producerVersion: '1', lang: 'en' };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: 'sample.entry', key: { name: 'Orchid' }, ...producer },
          { kind: 'code.file', key: { path: 'docs/a.md' }, ...producer },
          { kind: 'code.file', key: { path: 'docs/b.txt' }, ...producer },
        ],
        edges: [], removals: [],
      });
    });
    const opened = owner;
    const read = productGraphRead({ owner: opened, folder,
      fileTextQueue: async () => { throw new Error('This listing case reads no pinned text.'); } });
    const app = new Hono();
    mountOperations(app, { audience: 'published', permissions: ['read', 'discover'], read: async () => read.validated });
    server = serveCliFixture(app.fetch);
    const cli = (args: string[]) => runGraph([...args, '--api-url', server!.url.origin, '--json']);

    // Paths mode lists the files with no phrase and no guessed word; `.md` narrows the list.
    const paths = await cli(['search', '--mode', 'paths', '--path-suffix', '.md']);
    expect(paths.status).toBe(0);
    const pathData = JSON.parse(paths.stdout).data as { hits: { label: string }[]; coverage: { sourceText: string } };
    expect(pathData.hits.map(hit => hit.label)).toEqual(['docs/a.md']);
    expect(pathData.coverage.sourceText).toBe('unavailable');

    // Kinds list their entities: an empty phrase beside a filter is a listing, and the answer says the text was not searched.
    const entities = await cli(['search', '--kinds', 'sample.entry']);
    expect(entities.status).toBe(0);
    const listed = JSON.parse(entities.stdout).data as { hits: { label: string }[]; coverage: { excludedReasons?: string[] } };
    expect(listed.hits.map(hit => hit.label)).toEqual(['Orchid']);
    expect(listed.coverage.excludedReasons).toContain('NO_PHRASE_TO_SEARCH');

    // The bound deep-2 guessed at now answers with the field and the limit itself.
    const refused = await cli(['search', 'Orchid', '--limit', '100']);
    expect(refused.status).toBe(2);
    const refusedError = JSON.parse(refused.stdout).error as { code: string; path?: string; message: string };
    expect(refusedError).toEqual(expect.objectContaining({ code: 'INVALID_ARGUMENT', path: '/limit' }));
    expect(refusedError.message).toContain('50');
  } finally {
    await server?.stop(true);
    await owner?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test('plugin commands are local Commander operations with scoped discovery and JSON refusals', async () => {
  const root = new Command();
  const group = root.command('plugin');
  configureOperationCommands(group, 'plugin', () => {}, ['plugin']);
  expect(group.commands.map(command => command.name())).toEqual(['check', 'run']);
  const server = serveCliFixture();
  const listed = await runGraph(['describe', '--local', '--json', '--api-url', server.url.origin], undefined, main)
    .finally(() => server.stop(true));
  expect(listed.status).toBe(0);
  const local = JSON.parse(listed.stdout).data;
  expect(local.map((entry: { id: string }) => entry.id)).toEqual([
    'operations.list', 'operations.describe', 'plugin.check', 'plugin.run',
  ]);
  for (const entry of local) expect(entry).not.toHaveProperty('method');
  const invalid = await runGraph(['plugin', 'run', '/missing', '--repo', '.', '--plugins', '65', '--unit', '{"kind":"file","unitId":"u1","key":{}}', '--json'], undefined, main);
  expect(invalid.status).toBe(2);
  const run = registry.find(entry => entry.id === 'plugin.run')!;
  expect(run.error.parse(JSON.parse(invalid.stdout)).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/plugins' });

  const stoppedHome = mkdtempSync(join(tmpdir(), 'cli-stopped-'));
  try {
    const stopped = await runGraph(['plugin', 'check', '/missing', '--home', stoppedHome, '--json'], undefined, main);
    expect(stopped.status).toBe(1);
    expect(JSON.parse(stopped.stdout).error).toMatchObject({ code: 'OPERATION_UNAVAILABLE', message: expect.stringContaining('No madarch daemon') });
  } finally { rmSync(stoppedHome, { recursive: true, force: true }); }

  const token = process.env.MADARCH_RUN_TOKEN;
  try {
    process.env.MADARCH_RUN_TOKEN = 'attempt-token';
    for (const args of [['describe', '--local'], ['plugin', 'check', '/missing']]) {
      const refused = await runGraph([...args, '--json'], undefined, main);
      expect(refused.status).toBe(2);
      expect(refused.stdout).toBe('');
      expect(refused.stderr).toContain('error:');
    }
  } finally {
    if (token === undefined) delete process.env.MADARCH_RUN_TOKEN;
    else process.env.MADARCH_RUN_TOKEN = token;
  }
});
