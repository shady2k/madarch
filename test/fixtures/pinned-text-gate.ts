import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { graphSearch, graphText } from '../../src/operations/graph.js';
import { attemptReadOperations } from '../../src/operations/attempt-read.js';
import { operations } from '../../src/operations/registry.js';
import { readTraceSpans } from '../../src/obs/trace-report.js';
import { traceFileOf } from '../../src/obs/trace.js';
import { operationPath } from '../../src/operations/http-values.js';
import { localSignInUrl } from '../../scripts/local-sign-in.js';
import type { Operation } from '../../src/operations/contract.js';
import { browserFetch, completeBrowserFill, registerBrowserListener, issueCliToken } from '../browser-session.js';
import type { TestDatabaseOwner } from '../test-database.js';

// The release gate starts PostgreSQL and the daemon before it walks the compiled CLI repeatedly.
export const PINNED_TEXT_CASE_TIMEOUT_MS = 540_000;
const FILL_TIMEOUT_MS = 420_000;
const PEER_TIMEOUT_MS = 300_000;
export const PINNED_PHRASE = 'amber kestrels reconcile invoices';
export const LONG_PATH = 'src/orders/details/deep/source.txt';
export const LONG_LINES = Array.from({ length: 3_100 }, (_, index) =>
  index === 1499 ? 'oversized-' + 'ж'.repeat(30_000) : `line ${index + 1} ${PINNED_PHRASE}`);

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

async function runCli(argv: string[], env: NodeJS.ProcessEnv, body?: unknown, timeout = 150_000) {
  const child = Bun.spawn(argv, {
    stdout: 'pipe', stderr: 'pipe', env, signal: AbortSignal.timeout(timeout),
    stdin: body === undefined ? 'ignore' : new Blob([JSON.stringify(body)]),
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

export async function runReleasePinnedTextGate(
  fixture: { root: string; home: string; store: string },
  owner: TestDatabaseOwner,
  verify: () => Promise<void>,
): Promise<void> {
  const { root, home } = fixture;
  const binary = join(root, 'madarch');
  compile(binary, 'scripts/madarch.ts', 'src/graph/read-worker.ts');
  // The ACP peer accepts fixture commands only after the real session prompts it.
  const route = '/' + randomUUID();
  let gate: Promise<readonly object[]> | undefined;
  let issued: Attempt | undefined;
  let publicUrl = '';
  let publicToken = '';
  const rendezvous = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 0,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== route) return new Response(null, { status: 404 });
      if (gate !== undefined) return new Response('The gate already has its attempt.', { status: 409 });
      issued = await request.json() as Attempt;
      gate = runPinnedTextGate(binary, issued, route, owner, publicUrl, publicToken);
      try {
        return Response.json(await gate);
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
  let closeSession: (() => void) | undefined;
  try {
    mkdirSync(join(app, 'dist'), { recursive: true });
    writeFileSync(join(app, 'dist', 'index.html'), '<!doctype html><title>Fixture</title>');
    mkdirSync(adapter);
    // This gate covers the compiled CLI and publication. The separate executor
    // gate installs the real adapter and verifies the same version and mode.
    const dependency = join(adapter, 'node_modules', '@openai', 'codex');
    mkdirSync(join(dependency, 'bin'), { recursive: true });
    writeFileSync(join(dependency, 'bin', 'codex.js'), '');
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ version: '0.160.1' }));
    const peerSource = join(root, 'peer.ts');
    const hostFile = join(root, 'host-only.txt');
    writeFileSync(hostFile, 'Only the host can read this file.');
    writeFileSync(peerSource, `const gateAddress = ${JSON.stringify(new URL(route, rendezvous.url).href)};\n`
      + `const hostFile = ${JSON.stringify(hostFile)};\nconst gateTimeoutMs = ${PEER_TIMEOUT_MS};\n`
      + readFileSync(join(import.meta.dir, 'pinned-text-peer.ts'), 'utf8').replace(/^declare const (?:gateAddress|hostFile|gateTimeoutMs): (?:string|number);\n/gm, ''));
    compile(join(adapter, 'codex-acp'), peerSource);
    const daemon = await runCli([binary, 'start', '--home', home, '--port', '0', '--no-open'], env);
    expect(daemon.code, daemon.stdout + daemon.stderr).toBe(0);
    started = true;
    const address = /https?:\/\/\S+/u.exec(daemon.stdout)?.[0];
    if (address === undefined) throw new Error(`${import.meta.path}:98: The daemon printed no address: ${daemon.stdout}`);
    publicUrl = new URL('/products/graph-agent', address).href;
    closeSession = registerBrowserListener(publicUrl, localSignInUrl(daemon.stdout, new URL(address).origin));
    const statusUrl = new URL('/products/graph-agent/api/status', address);
    const deadline = Date.now() + 120_000;
    let published = false;
    let lastStatus = 'no response';
    while (Date.now() < deadline) {
      const response = await browserFetch(statusUrl);
      const status = await response.json() as { publication?: string; error?: { code: string } };
      lastStatus = `HTTP ${response.status}, ${status.publication ?? status.error?.code ?? 'no publication state'}`;
      if (response.ok && status.publication === 'published') {
        published = true;
        break;
      }
      await Bun.sleep(250);
    }
    if (!published) {
      const log = Bun.file(join(home, '.madarch-daemon.log'));
      const tail = await log.exists() ? (await log.text()).trim().split('\n').slice(-12).join('\n') : '';
      throw new Error(`${statusUrl}: The daemon did not publish the catalogue (${lastStatus}).\n${tail}`);
    }

    publicToken = await issueCliToken(address, home);
    const run = await completeBrowserFill(browserFetch, publicUrl, { selected: ['domain'], agent: 'codex', retries: 0 }, FILL_TIMEOUT_MS);
    if (gate === undefined || issued === undefined) throw new Error(`${import.meta.path}: The confined ACP peer never reached its prompt.`);
    await gate;
    const traceFile = traceFileOf(fixture.store, run);
    expect(traceFile).toBeDefined();
    const reads = readTraceSpans(traceFile!).filter(span => span.name === 'fill.agent.command'
      && span.attributes['madarch.run'] === run && span.attributes['http.response.status_code'] === 200);
    for (const entry of attemptReadOperations) {
      expect(reads.some(span => span.attributes['madarch.command'] === entry.path!.slice(1)
        && String(span.attributes['madarch.argv']).startsWith(entry.command!.join(' ')))).toBe(true);
    }
    await verify();
    const revoked = await fetch(new URL(attemptReadOperations[0].path!, issued.url), {
      headers: { authorization: `Bearer ${issued.token}` }, signal: AbortSignal.timeout(2_000),
    }).catch((error: Error) => {
      if (error.name === 'TimeoutError') throw error;
      return undefined;
    });
    expect(revoked?.ok ?? false).toBe(false);
  } catch (error) {
    // The public run can reach its terminal state before the fixture reports the rejected call.
    if (gate !== undefined) await gate;
    const daemonLog = Bun.file(join(home, '.madarch-daemon.log'));
    const diagnostics = await daemonLog.exists() ? (await daemonLog.text()).split('\n')
      .filter(line => line.includes('madarch fill:') || line.includes('"level":"error"')).slice(-12) : [];
    if (diagnostics.length > 0) throw new Error([String(error), ...diagnostics].join('\n'), { cause: error });
    throw error;
  } finally {
    closeSession?.();
    await rendezvous.stop(true);
    if (started) await runCli([binary, 'stop', '--home', home], env);
  }
}

function operation(id: string): Operation {
  const entry = operations.find(entry => entry.id === id);
  if (entry === undefined) throw new Error(`${import.meta.path}:130: Operation ${id} is missing from the registry.`);
  return entry;
}

async function runPinnedTextGate(
  binary: string, attempt: Attempt, route: string, owner: TestDatabaseOwner, publicUrl: string, publicToken: string,
): Promise<readonly object[]> {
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
    return result;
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
      if (entry.id === 'attempt.ls' && input.path !== undefined) args.push(String(input.path));
      if (entry.id === 'attempt.cat') args.push('--', ...(input.paths as string[]));
      if (entry.id === 'attempt.grep') {
        if (input.from !== undefined) args.push('--from', String(input.from));
        args.push('--', String(input.text), ...(input.path === undefined ? [] : [String(input.path)]));
      }
      if (entry.id === 'attempt.show') args.push(String(input.kind));
      if (entry.id === 'operations.describe') args.push(String(input.operationId));
      if (entry.permission === 'submit') {
        args.push('--stdin');
        body = input;
      }
      raw = JSON.parse((await command(origin, args, body, status === 200 ? 0 : 2)).stdout);
    }
    const parsed = (status === 200 ? entry.output : entry.error).safeParse(raw);
    expect(parsed.success, `${entry.id} ${origin}: ${JSON.stringify(parsed.error?.issues)}\n${JSON.stringify(raw)}`).toBe(true);
    return raw;
  };
  const parity = async (entry: Operation, input: Record<string, unknown>, status = 200) => {
    const answer = await call('REST', entry, input, status);
    // The turn breaker stops after three identical refusals. Compare refusals twice within this same live attempt.
    const compared = status === 200 ? origins.slice(1) : ['bwrap'] as const;
    await Promise.all(compared.map(async origin => {
      expect(await call(origin, entry, input, status), `${entry.id} ${origin}`).toEqual(answer);
    }));
    return answer;
  };

  const [ls, cat, grep, show] = attemptReadOperations;
  for (const context of ['missing', 'invalid']) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST', body: JSON.stringify({ args: ['--help'], context }), signal: AbortSignal.timeout(10_000),
    });
    expect(await response.json()).toMatchObject({ code: 2, stdout: '', stderr: expect.stringContaining('Invalid fill attempt context') });
  }
  await Promise.all((['CLI', 'bwrap'] as const).map(async origin => {
    const help = (await command(origin, ['--help'])).stdout;
    expect(help).toMatch(/^  ls\b/m);
    expect(help).not.toMatch(/^  (?:start|login|work)\b/m);
    expect((await command(origin, ['grep', '--help'])).stdout).toContain('Literal, case-sensitive search text');
    for (const args of [['graph', 'schema'], ['graph', 'search'], ['graph', 'show'], ['graph', 'text']]) {
      expect((await command(origin, args, undefined, 2)).stdout).toBe('');
    }
  }));
  const listed = await parity(operation('operations.list'), {}) as { data: { id: string }[] };
  const ids = listed.data.map(entry => entry.id);
  expect(ids).toEqual(expect.arrayContaining([
    'attempt.ls', 'attempt.cat', 'attempt.grep', 'attempt.show', 'attempt.submit', 'operations.list', 'operations.describe',
  ]));
  const publishedOnly = ['graph.schema', 'graph.search', 'graph.show', 'graph.text', 'entity.list', 'work.list', 'fill.start'];
  for (const id of publishedOnly) expect(ids).not.toContain(id);
  const describer = operation('operations.describe');
  expect(await parity(describer, { operationId: 'attempt.submit' })).toMatchObject({
    data: {
      id: 'attempt.submit',
      input: { properties: { vertices: { items: { properties: { factId: expect.any(Object) } } } } },
    },
  });
  await call('REST', describer, { operationId: 'graph.search' }, 404);
  for (const id of ['graph.schema', 'graph.search', 'graph.show', 'graph.text']) {
    const entry = operation(id);
    const refused = await fetch(new URL(entry.path!, url), { method: entry.method!, headers: { authorization: `Bearer ${token}` } });
    expect(refused.status).toBe(404);
  }
  const unauthorized = await fetch(new URL(ls.path!, url));
  expect(unauthorized.status).toBe(401);
  const foreign = await fetch(new URL(ls.path!, url), { headers: { authorization: 'Bearer ' + 'f'.repeat(64) } });
  expect(foreign.status).toBe(401);

  const folder = await parity(ls, { path: 'src/orders' });
  expect(ls.output.parse(folder)).toMatchObject({ data: { text: expect.stringContaining('src/orders/details/\n') } });
  const deep = await parity(ls, { path: 'src/orders/details' });
  expect(ls.output.parse(deep)).toEqual({ data: { text: 'src/orders/details/deep/\n' } });

  const sourcePath = 'src/orders/settlement.txt';
  const batch = cat.output.parse(await parity(cat, { paths: [sourcePath + ':2-2', 'README.md:1-1'] })).data!;
  expect(batch.text).toContain(PINNED_PHRASE);
  expect(batch.text).toContain('==> README.md <==');
  expect(batch.text).not.toContain('Uncommitted replacement');
  const source = batch.files?.[0];
  expect(source).toMatchObject({ path: sourcePath, first: 2, last: 2, evidenceBase: { path: sourcePath } });
  const citation = source?.evidenceBase;
  if (citation === undefined || typeof citation.commit !== 'string') throw new Error('The pinned source did not provide a commit citation.');
  const evidence = { ...citation, lineStart: 2, lineEnd: 2 };
  await parity(cat, { paths: ['src/orders/new-untracked.txt'] }, 422);
  await parity(cat, { paths: ['src/orders/link.txt'] }, 422);
  await parity(cat, { paths: ['../outside.txt'] }, 400);
  const found = grep.output.parse(await parity(grep, { text: PINNED_PHRASE, path: sourcePath })).data!;
  expect(found.text).toContain(`${sourcePath}:2:${PINNED_PHRASE}`);
  expect(found.text).toContain(`${sourcePath}:1:Settlement routine`);
  const literal = grep.output.parse(await parity(grep, { text: '[amber.*]', path: sourcePath })).data!;
  expect(literal.text).toBe('');
  const scope = await parity(show, { kind: 'domain' });
  expect(show.output.parse(scope)).toMatchObject({ data: { text: expect.stringContaining('domain\n') } });

  const key = { name: 'Invoice reconciliation' };
  // The published API and CLI still share the text index. The attempt's Git search already answered while it was cold.
  const publicSearch = async () => {
    const args = ['graph', 'search', PINNED_PHRASE, '--limit', '20', '--json'];
    const address = `${publicUrl}${graphSearch.path}?query=${encodeURIComponent(PINNED_PHRASE)}&limit=20`;
    const response = await browserFetch(address, { signal: AbortSignal.timeout(15_000) });
    expect(response.status).toBe(200);
    const raw = await response.json();
    const cli = await runCli([binary, ...args, '--api-url', publicUrl], { MADARCH_TOKEN: publicToken });
    expect(cli.code, cli.stderr).toBe(0);
    const actual = graphSearch.output.parse(JSON.parse(cli.stdout));
    const expected = graphSearch.output.parse(raw);
    expect(actual.data).toEqual(expected.data);
    return expected.data as { hits: { ref: { uid: string }; label: string }[]; coverage: { sourceText: string; excludedReasons: string[] } };
  };
  await owner.transaction('write', async tx => {
    await tx.query('LOCK TABLE pinned_text_publication IN SHARE MODE');
    const cold = await publicSearch();
    expect(cold.hits).toEqual([]);
    expect(cold.coverage.excludedReasons).toContain('PINNED_TEXT_INDEX_LAGGING');
  });
  let indexReady = false;
  for (const delay of [0, 1_000, 2_000, 4_000, 8_000, 16_000]) {
    if (delay > 0) await Bun.sleep(delay);
    const response = await browserFetch(`${publicUrl}${graphSearch.path}?query=${encodeURIComponent(PINNED_PHRASE)}&limit=20`);
    const indexed = graphSearch.output.parse(await response.json()).data as Awaited<ReturnType<typeof publicSearch>>;
    if (indexed.coverage.sourceText !== 'complete') continue;
    const ready = await publicSearch();
    const hit = ready.hits.find(one => one.label === sourcePath);
    expect(hit).toBeDefined();
    const publicRead = await browserFetch(`${publicUrl}${graphText.path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: { uid: hit!.ref.uid }, field: 'source', lineStart: 2, lineEnd: 2 }),
    });
    expect(publicRead.status).toBe(200);
    const data = graphText.output.parse(await publicRead.json()).data as { text: string };
    expect(data.text.trim()).toBe(PINNED_PHRASE);
    indexReady = true;
    break;
  }
  expect(indexReady).toBe(true);

  // The sandbox sees the same output in JSON, while the continuation goes only to stderr.
  for (const name of ['cat', 'grep'] as const) {
    const numbers: number[] = [];
    let next: number | undefined = 1;
    let pageCount = 0;
    while (next !== undefined) {
      const args: string[] = name === 'cat' ? ['cat', '--json', `${LONG_PATH}:${next}-${LONG_LINES.length}`]
        : ['grep', '--json', '--from', `${LONG_PATH}:${next}`, PINNED_PHRASE, LONG_PATH];
      const { stdout, stderr } = await command('bwrap', args);
      const parsed = JSON.parse(stdout) as { data: { text: string }; diagnostic?: string };
      expect(parsed.diagnostic).toBeUndefined();
      expect(Buffer.byteLength(parsed.data.text)).toBeLessThanOrEqual(50_000);
      expect(parsed.data.text.trimEnd().split('\n').length).toBeLessThanOrEqual(2_500);
      const rows = parsed.data.text.trimEnd().split('\n').slice(1);
      for (const row of rows) {
        const match = name === 'cat' ? /^(\d+): (.*)$/u.exec(row) : /:(\d+):(.*)$/u.exec(row);
        expect(match).not.toBeNull();
        const line = Number(match![1]);
        expect(match![2]).toBe(line === 1500 ? '[line omitted: exceeds the output limit]' : LONG_LINES[line - 1]!);
        numbers.push(line);
      }
      const following = / line (\d+) with madarch /u.exec(stderr);
      const resumed: number | undefined = following === null ? undefined : Number(following[1]);
      if (resumed !== undefined) expect(resumed).toBeGreaterThan(next);
      next = resumed;
      expect(++pageCount).toBeLessThan(8);
    }
    expect(numbers).toEqual(LONG_LINES.map((_, index) => index + 1));
    expect(pageCount).toBeGreaterThan(1);
  }
  const base = '/api/fill-runs/' + encodeURIComponent(run) + '/units/' + encodeURIComponent(unit);
  const unitCommands = await fetch(new URL('/api/openapi.json', url), { headers: { authorization: 'Bearer ' + token } });
  expect(unitCommands.status).toBe(200);
  const advertised = JSON.stringify(await unitCommands.json());
  for (const name of ['put-entities', 'put-relations', 'retract-facts', 'finish']) {
    expect(advertised).not.toContain('/units/{unit}/' + name);
  }
  const retired = await fetch(new URL(base + '/put-entities', url), {
    method: 'POST', headers: { authorization: 'Bearer ' + token },
  });
  expect(retired.status).toBe(404);
  return [{ kind: 'domain', key, values: { description: PINNED_PHRASE }, evidence }];
}
