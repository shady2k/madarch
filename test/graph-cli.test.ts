import { Hono } from 'hono';
import { mountOperations } from '../src/server/operations.js';
import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { openFillRunQueue } from '../src/fill/run-jobs.js';
import { startFillRunHttp } from '../src/fill/run-http.js';
import { declareFileTextQueue } from '../src/knowledge/file-texts.js';
import { productGraphRead } from '../src/knowledge/product-graph-read.js';
import { main } from '../src/product/cli.js';
import { readProduct } from '../src/product/manifest.js';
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

test('graph and fill share the public CLI and the scoped run client', async () => {
  const received: unknown[] = [];
  const run = startFillRunHttp('commander-fixture', undefined, async (command, input) => {
    received.push([command, input]);
    return { answer: { data: 'accepted' }, isError: false };
  }, async request => {
    const url = new URL(request.url);
    received.push([url.pathname, request.method === 'GET' ? Object.fromEntries(url.searchParams) : await request.json()]);
    return Response.json({ data: 'accepted' });
  });
  try {
    for (const [args, input] of [
      [['graph', 'search', '--json', '--stdin'], { query: 'Orchid' }],
      [['graph', 'show', '--json', '--stdin'], { targets: [{ kind: 'sample.entry', key: { name: 'Orchid' } }] }],
      [['fill', 'finish', '--json'], { status: 'complete' }],
    ] as const) {
      const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...args], {
        env: { ...process.env, MADARCH_API_URL: run.url, MADARCH_RUN_TOKEN: run.token },
        stdin: new Blob([JSON.stringify(input)]), stdout: 'pipe', stderr: 'pipe',
      });
      const [code, out, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect({ code, out, error }).toEqual({ code: 0, out: '{"data":"accepted"}\n', error: '' });
    }
    expect(received).toEqual([
      ['/api/graph/search', { query: 'Orchid' }],
      ['/api/graph/entities:lookup', { targets: [{ kind: 'sample.entry', key: { name: 'Orchid' } }] }],
      ['finish_fill', { status: 'complete' }],
    ]);
  } finally {
    await run.close();
  }
});

test('graph reads a real product store and emits the shared port JSON', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-graph-cli-'));
  const kind = 'sample.entry';
  let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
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
    const identity = readProduct(folder);
    if (!identity.ok) throw new Error(`${identity.file}:${identity.line}: ${identity.message}`);
    const opened = owner;
    const read = productGraphRead({
      owner: opened,
      folder,
      product: () => identity.product,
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
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch });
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
