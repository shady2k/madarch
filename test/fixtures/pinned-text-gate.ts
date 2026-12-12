import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { delimiter, dirname, join } from 'node:path';
import { graphSearch, graphText } from '../../src/operations/graph.js';
import { operations } from '../../src/operations/registry.js';
import { operationPath } from '../../src/operations/http-values.js';
import type { Operation } from '../../src/operations/contract.js';
import type { TestDatabaseOwner } from '../test-database.js';

interface SearchData {
  hits: { ref: { uid: string }; match: { field: string } }[];
  total: number;
  coverage: { sourceText: string; excludedReasons: string[] };
}

interface TextData {
  text: string;
  range: { lineStart: number; lineEnd: number };
  source?: { path: string; repository: string };
  evidenceBase?: { target: unknown; path: string; digest: string; commit?: string };
}

export const PINNED_PHRASE = 'amber kestrels reconcile invoices';

function compile(output: string, ...entries: string[]): void {
  const built = Bun.spawnSync([process.execPath, 'build', '--compile', '--compile-autoload-package-json',
    ...entries, '--outfile', output]);
  expect(built.exitCode, `${output}: ${built.stderr.toString()}`).toBe(0);
}

interface Attempt {
  port: number;
  url: string;
  token: string;
  run: string;
  unit: string;
}

async function runCli(argv: string[], env: NodeJS.ProcessEnv, body?: unknown) {
  const child = Bun.spawn(argv, {
    stdout: 'pipe', stderr: 'pipe', env, signal: AbortSignal.timeout(150_000),
    stdin: body === undefined ? 'ignore' : new Blob([JSON.stringify(body)]),
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

export async function runReleasePinnedTextGate(
  fixture: { root: string; home: string; product: string },
  owner: TestDatabaseOwner,
  verify: (uid: string) => Promise<void>,
): Promise<void> {
  const { root, home, product } = fixture;
  const binary = join(root, 'madarch');
  compile(binary, 'scripts/madarch.ts', 'src/graph/read-worker.ts');
  // The ACP peer accepts fixture commands only after the real session prompts it.
  const route = '/' + randomUUID();
  let gate: Promise<string> | undefined;
  let publicUrl = '';
  const rendezvous = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 180,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== route) return new Response(null, { status: 404 });
      if (gate !== undefined) return new Response('The gate already has its attempt.', { status: 409 });
      const attempt = await request.json() as Attempt;
      gate = runPinnedTextGate(binary, attempt, route, owner, publicUrl);
      try {
        await gate;
        return new Response(null, { status: 204 });
      } catch (error) {
        return new Response(String(error), { status: 500 });
      }
    },
  });
  const app = join(root, 'app-dist');
  const adapter = join(root, 'adapter');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, MADARCH_HOME: home, MADARCH_APP: app,
    PATH: [adapter, process.env.PATH].filter(Boolean).join(delimiter) };
  delete env.MADARCH_PLUGIN_SANDBOX;
  delete env.MADARCH_FILL_SANDBOX;
  delete env.MADARCH_STORE_OWNER_URL;
  delete env.MADARCH_STORE_OWNER_TOKEN;
  let started = false;
  try {
    mkdirSync(join(app, 'dist'), { recursive: true });
    writeFileSync(join(app, 'dist', 'index.html'), '<!doctype html><title>Fixture</title>');
    mkdirSync(adapter);
    const peerSource = join(root, 'peer.ts');
    writeFileSync(peerSource, `const gateAddress = ${JSON.stringify(new URL(route, rendezvous.url).href)};\n`
      + readFileSync(join(import.meta.dir, 'pinned-text-peer.ts'), 'utf8').replace('declare const gateAddress: string;\n', ''));
    compile(join(adapter, 'codex-acp'), peerSource);
    const daemon = await runCli([binary, 'start', '--home', home, '--port', '0'], env);
    expect(daemon.code, daemon.stdout + daemon.stderr).toBe(0);
    started = true;
    const address = /https?:\/\/\S+/u.exec(daemon.stdout)?.[0];
    if (address === undefined) throw new Error(`${import.meta.path}:98: The daemon printed no address: ${daemon.stdout}`);
    publicUrl = new URL('/products/graph-agent', address).href;
    const statusUrl = new URL('/products/graph-agent/api/status', address);
    const deadline = Date.now() + 60_000;
    let published = false;
    while (Date.now() < deadline) {
      const response = await fetch(statusUrl).catch(() => undefined);
      if (response?.ok && (await response.json() as { publication?: string }).publication === 'done') {
        published = true;
        break;
      }
      await Bun.sleep(250);
    }
    expect(published, `${statusUrl}: The daemon did not publish the catalogue.`).toBe(true);

    const fill = await runCli([binary, 'fill', 'start', '--product', product, '--home', home,
      '--kind', 'domain', '--agent', 'codex', '--retries', '0', '--wait', '--json'], env);
    if (gate === undefined) throw new Error(`${import.meta.path}:114: The confined ACP peer never reached its prompt. ${fill.stdout} ${fill.stderr}`);
    const uid = await gate;
    expect(fill.code, fill.stdout + fill.stderr).toBe(0);
    const runId = (JSON.parse(fill.stdout) as { runId: string }).runId;
    const run = await runCli([binary, 'fill', 'show', runId, '--product', product, '--home', home, '--json'], env);
    expect(run.code, run.stdout + run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ run: { state: 'succeeded' } });
    await verify(uid);
  } finally {
    await rendezvous.stop(true);
    if (started) await runCli([binary, 'stop', '--home', home], env);
  }
}

function operation(id: string): Operation {
  const entry = operations.find(entry => entry.id === id);
  if (entry === undefined) throw new Error(`${import.meta.path}:130: Operation ${id} is missing from the registry.`);
  return entry;
}

async function runPinnedTextGate(binary: string, attempt: Attempt, route: string, owner: TestDatabaseOwner, publicUrl: string): Promise<string> {
  const { port, url, token, run, unit } = attempt;
  if (!port || !url || !token || !run || !unit) throw new Error(`${import.meta.path}:136: The fill did not grant an attempt endpoint.`);
  const cliEnv = { MADARCH_API_URL: url, MADARCH_RUN_TOKEN: token, MADARCH_RUN_ID: run, MADARCH_UNIT_ID: unit };
  const origins = ['REST', 'CLI', 'bwrap'] as const;
  type Origin = typeof origins[number];
  const command = async (origin: 'CLI' | 'bwrap', args: string[], body?: unknown, exit = 0) => {
    const result = origin === 'CLI' ? await runCli([binary, ...args], cliEnv, body)
      : await fetch(`http://127.0.0.1:${port}${route}`, {
        method: 'POST', body: JSON.stringify({ args, body }), signal: AbortSignal.timeout(30_000),
      }).then(response => response.json() as Promise<{ code: number; stdout: string; stderr: string }>);
    expect(result.code, `${origin} madarch ${args.join(' ')}: ${result.stderr}\n${result.stdout}`).toBe(exit);
    return result.stdout;
  };
  const call = async (origin: Origin, entry: Operation, input: Record<string, unknown>, status = 200) => {
    const query = entry.method === 'GET';
    let raw: unknown;
    if (origin === 'REST') {
      const parameters = { run, unit, ...input };
      const queryEntries = new Map(Object.entries(input));
      const path = operationPath(entry.path!, name => {
        queryEntries.delete(name);
        return encodeURIComponent(String(parameters[name as keyof typeof parameters]));
      });
      const address = new URL(path, url);
      if (query) for (const [key, value] of queryEntries) address.searchParams.set(key, String(value));
      const response = await fetch(address, {
        method: entry.method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(query ? {} : { body: JSON.stringify(input) }),
      });
      raw = await response.json();
      expect(response.status, `${entry.id} REST: ${JSON.stringify(raw)}`).toBe(status);
    } else {
      const args = [...entry.command!, '--json'];
      let body: Record<string, unknown> | undefined;
      if (entry.id === 'operations.describe') {
        args.push(String(input.operationId));
      } else if (entry.id === graphSearch.id) {
        args.push(String(input.query), '--limit', String(input.limit));
      } else {
        args.push('--stdin');
        body = input;
      }
      raw = JSON.parse(await command(origin, args, body, status === 200 ? 0 : 2));
    }
    const parsed = (status === 200 ? entry.output : entry.error).safeParse(raw);
    expect(parsed.success, `${entry.id} ${origin}: ${JSON.stringify(parsed.error?.issues)}\n${JSON.stringify(raw)}`).toBe(true);
    return raw;
  };
  const parity = async (entry: Operation, input: Record<string, unknown>, status = 200) => {
    const answer = await call('REST', entry, input, status);
    for (const origin of origins.slice(1)) expect(await call(origin, entry, input, status), `${entry.id} ${origin}`).toEqual(answer);
    return answer;
  };

  for (const origin of ['CLI', 'bwrap'] as const) {
    expect(await command(origin, ['graph', 'search', '--help'])).toContain('Search names, paths, aliases and text');
  }
  const describe = operation('operations.describe');
  await parity(describe, { operationId: 'graph.search' });
  const unknown = await parity(describe, { operationId: 'graph.missing' }, 404);
  expect(describe.error.parse(unknown).error).toMatchObject({ code: 'OPERATION_UNAVAILABLE', path: '/operationId' });
  const search = { query: PINNED_PHRASE, limit: 20 };
  // Keep publication cold for all three requests while the production worker claims the job.
  // SHARE allows concurrent reads and blocks the worker's publication writes until the sample ends.
  await owner.transaction('write', async tx => {
    await tx.query('LOCK TABLE pinned_text_publication IN SHARE MODE');
    const lagging = graphSearch.output.parse(await parity(graphSearch, search)).data as SearchData;
    expect(lagging.hits).toEqual([]);
    expect(lagging.coverage.sourceText).toBe('unavailable');
    expect(lagging.coverage.excludedReasons).toContain('PINNED_TEXT_INDEX_LAGGING');
  });
  let coverage: SearchData['coverage'] | undefined;
  for (const delay of [0, 1_000, 2_000, 4_000, 8_000, 16_000]) {
    if (delay > 0) await Bun.sleep(delay);
    coverage = (graphSearch.output.parse(await call('REST', graphSearch, search)).data as SearchData).coverage;
    if (coverage.sourceText === 'complete') break;
    expect(coverage.excludedReasons).toContain('PINNED_TEXT_INDEX_LAGGING');
  }
  expect(coverage?.sourceText, `The fill role did not publish the pinned text index: ${JSON.stringify(coverage)}`).toBe('complete');
  const ready = graphSearch.output.parse(await parity(graphSearch, search)).data as SearchData;

  const [hit] = ready.hits;
  expect(ready.total).toBe(1);
  expect(hit?.match.field).toBe('source');
  // The ACP peer is blocked on this request, so the fill is still running while the public route reads the pinned blob.
  const publicRead = await fetch(`${publicUrl}/api/graph/text:read`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: { uid: hit!.ref.uid }, field: hit!.match.field, lineStart: 2, lineEnd: 2 }),
    signal: AbortSignal.timeout(45_000),
  });
  const publicBody = await publicRead.json();
  expect(publicRead.status, JSON.stringify(publicBody)).toBe(200);
  expect((graphText.output.parse(publicBody).data as TextData).text.trim()).toBe(PINNED_PHRASE);
  const text = graphText.output.parse(await parity(graphText, {
    target: { uid: hit!.ref.uid }, field: hit!.match.field, lineStart: 2, lineEnd: 2,
  })).data as TextData;
  expect(text.range).toEqual({ lineStart: 2, lineEnd: 2 });
  expect(text.text.trim()).toBe(PINNED_PHRASE);
  if (text.evidenceBase === undefined || text.source === undefined) {
    throw new Error(`${import.meta.path}:225: The graph text has no pinned source citation.`);
  }
  const evidence = { ...text.evidenceBase, ...text.range };
  const key = { name: 'Invoice reconciliation' };
  const publish = async (entry: Operation, input: Record<string, unknown>, primary: Origin) => {
    const answer = await call(primary, entry, input);
    expect(answer).toMatchObject({ data: { receipt: expect.any(String), items: [{ status: 'accepted' }] } });
    const data = (answer as { data: { receipt: string; items: { status: string; uid?: string }[] } }).data;
    for (const origin of origins.filter(origin => origin !== primary)) {
      expect(await call(origin, entry, input)).toEqual({
        ...(answer as object), data: { ...data, items: data.items.map(item => ({ ...item, status: 'duplicate' })) },
      });
    }
    return data.items[0]?.uid;
  };
  const uid = await publish(operation('fill.unit.put-entities'), {
    entities: [{ key, values: { description: text.text.trim() }, evidence }],
  }, 'bwrap');
  expect(uid).toEqual(expect.any(String));
  await publish(operation('fill.unit.put-relations'), {
    relations: [{
      kind: 'domain.covers-folder', from: { uid },
      to: { kind: 'code.directory', key: { path: dirname(text.source.path) }, keyEdges: {
        'code.directory-repository': { kind: 'code.repository', key: { name: text.source.repository } },
      } },
      evidence,
    }],
  }, 'CLI');
  expect(await parity(operation('fill.unit.finish'), { status: 'complete' })).toMatchObject({
    data: { requestedStatus: 'complete', effectiveStatus: 'complete', acceptedCount: 2, rejectedCount: 0 },
  });
  return uid!;
}
