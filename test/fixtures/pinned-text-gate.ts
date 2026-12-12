import { expect } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { graphSearch, graphText } from '../../src/operations/graph.js';
import { operations } from '../../src/operations/registry.js';
import { operationPath } from '../../src/operations/http-values.js';
import type { Operation } from '../../src/operations/contract.js';
import { fillBwrapArguments } from '../../src/plugin/sandbox.js';
import { declarePinnedTextIndexQueue, servePinnedTextIndexes } from '../../src/knowledge/pinned-text-build.js';
import { openFillRunQueue } from '../../src/fill/run-jobs.js';
import { readBlobThroughPlugin } from '../../src/plugin/file-reads.js';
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

export function compilePinnedTextCli(root: string): string {
  const binary = join(root, 'madarch');
  const compiled = Bun.spawnSync([process.execPath, 'build', '--compile', 'scripts/madarch.ts',
    'src/graph/read-worker.ts', '--outfile', binary]);
  if (compiled.exitCode !== 0) throw new Error(`${import.meta.path}:33: ${binary}: ${compiled.stderr.toString()}`);
  return binary;
}

function operation(id: string): Operation {
  const entry = operations.find(entry => entry.id === id);
  if (entry === undefined) throw new Error(`${import.meta.path}:39: Operation ${id} is missing from the registry.`);
  return entry;
}

export async function runPinnedTextGate(options: {
  binary: string; cwd: string; env: Readonly<Record<string, string>>; owner: TestDatabaseOwner; store: string;
}): Promise<string> {
  const { binary, cwd, env, owner, store } = options;
  const { MADARCH_API_URL: url, MADARCH_RUN_TOKEN: token, MADARCH_RUN_ID: run, MADARCH_UNIT_ID: unit } = env;
  if (!url || !token || !run || !unit) throw new Error(`${import.meta.path}:48: The fill did not grant an attempt endpoint.`);
  const home = join(cwd, 'gate-home');
  mkdirSync(home, { recursive: true });
  const scopedEnv = { MADARCH_API_URL: url, MADARCH_RUN_TOKEN: token, MADARCH_RUN_ID: run, MADARCH_UNIT_ID: unit };
  const origins = ['REST', 'CLI', 'bwrap'] as const;
  type Origin = typeof origins[number];
  const runCli = async (origin: 'CLI' | 'bwrap', args: string[], body?: unknown, exit = 0) => {
    const argv = origin === 'CLI' ? [binary, ...args] : ['bwrap', ...fillBwrapArguments({
      mounts: [], environment: {}, nixLd: false, problems: [],
    }, {
      cwd, home, mounts: [{ source: binary, destination: '/runtime/madarch' }],
      command: ['/runtime/madarch', ...args], runtimeMounts: ['/lib', '/lib64', '/usr/lib', '/nix/store'],
    })];
    const child = Bun.spawn(argv, {
      stdout: 'pipe', stderr: 'pipe', env: scopedEnv,
      stdin: body === undefined ? 'ignore' : new Blob([JSON.stringify(body)]),
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, `${origin} madarch ${args.join(' ')}: ${err}\n${out}`).toBe(exit);
    return out;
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
      raw = JSON.parse(await runCli(origin, args, body, status === 200 ? 0 : 2));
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
    expect(await runCli(origin, ['graph', 'search', '--help'])).toContain('Search names, paths, aliases and text');
  }
  const describe = operation('operations.describe');
  await parity(describe, { operationId: 'graph.search' });
  const unknown = await parity(describe, { operationId: 'graph.missing' }, 404);
  expect(describe.error.parse(unknown).error).toMatchObject({ code: 'OPERATION_UNAVAILABLE', path: '/operationId' });
  const search = { query: PINNED_PHRASE, limit: 20 };
  const lagging = graphSearch.output.parse(await parity(graphSearch, search)).data as SearchData;
  expect(lagging.hits).toEqual([]);
  expect(lagging.coverage.sourceText).toBe('unavailable');
  expect(lagging.coverage.excludedReasons).toContain('PINNED_TEXT_INDEX_LAGGING');

  // The real attempt owns the request. A worker claims and builds it only after all three cold reads.
  const queue = await openFillRunQueue(owner);
  const log: string[] = [];
  try {
    await declarePinnedTextIndexQueue(queue);
    const processed = await servePinnedTextIndexes(queue, owner, {
      readBlob: async ask => await readBlobThroughPlugin(ask, { store }),
      log: line => log.push(line),
    });
    expect(processed).toBe(1);
  } finally {
    await queue.stop();
  }
  const ready = graphSearch.output.parse(await parity(graphSearch, search)).data as SearchData;
  expect(ready.coverage.sourceText, log.join('\n')).toBe('complete');

  const [hit] = ready.hits;
  expect(ready.total).toBe(1);
  expect(hit?.match.field).toBe('source');
  const text = graphText.output.parse(await parity(graphText, {
    target: { uid: hit!.ref.uid }, field: hit!.match.field, lineStart: 2, lineEnd: 2,
  })).data as TextData;
  expect(text.range).toEqual({ lineStart: 2, lineEnd: 2 });
  expect(text.text.trim()).toBe(PINNED_PHRASE);
  if (text.evidenceBase === undefined || text.source === undefined) {
    throw new Error(`${import.meta.path}:148: The graph text has no pinned source citation.`);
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
