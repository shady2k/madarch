import { Hono } from 'hono';
import { mountOperations } from '../src/server/operations.js';
import { expect, test } from 'bun:test';
import { fillCommands } from '../src/fill/commands/dispatch.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { bwrapArguments, fillBwrapArguments } from '../src/plugin/sandbox.js';
import { startFillRunHttp } from '../src/fill/attempt-listener.js';

test('only the live listener accepts its own run token', async () => {
  const abort = new AbortController();
  let calls = 0;
  const opened = startFillRunHttp('run-a', 'unit', abort.signal, async () => {
    calls++;
    return Response.json({ data: { status: 'complete' } });
  });
  const other = startFillRunHttp('run-b', 'unit', undefined, async () => {
    throw new Error('A token from a different run authorized the request');
  });
  function request(url: string, token: string) {
    return fetch(new URL('/api/fill-runs/fixture/units/fixture/finish', url), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{"status":"complete"}',
    });
  }
  try {
    expect(new URL(opened.url).hostname).toBe('127.0.0.1');
    expect((await request(other.url, opened.token)).status).toBe(401);
    const malformed = await request(opened.url, 'wrong');
    expect(malformed.status).toBe(401);
    expect(await malformed.json()).toMatchObject({
      error: { message: expect.stringContaining('A valid token for this fill attempt is required.') },
    });
    expect((await request(opened.url, opened.token)).status).toBe(200);
    expect((await request(opened.url, opened.token)).status).toBe(200);
    expect(calls).toBe(2);
    abort.abort();
    await expect(request(opened.url, opened.token)).rejects.toThrow();
    expect(calls).toBe(2);
  } finally {
    await opened.close();
    await other.close();
  }
});

test('requests authenticated for a closed attempt stay refused even when they were queued', async () => {
  let unblock!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let calls = 0;
  const endpoint = startFillRunHttp('queued-attempt', 'unit', undefined, async () => {
    calls += 1;
    entered();
    await blocked;
    return Response.json({});
  });
  const request = () => fetch(new URL('/api/fill-runs/fixture/units/fixture/finish', endpoint.url), {
    method: 'POST', headers: { authorization: `Bearer ${endpoint.token}` }, body: '{}',
  }).catch(() => undefined);
  const running = request();
  try {
    await started;
    const waiting = request();
    const closing = endpoint.close();
    unblock();
    await Promise.all([running, waiting, closing]);
    expect(calls).toBe(1);
  } finally {
    unblock();
    await endpoint.close();
  }
});

test('fill bubblewrap sees its own workspace and command binds', () => {
  const runtime = { mounts: ['/tmp'], environment: {}, nixLd: false, problems: [] };
  const args = fillBwrapArguments(runtime, {
    cwd: '/fixture/workspace', home: '/fixture/agent-home', mounts: [
      { source: '/host/madarch', destination: '/runtime/madarch' },
      { source: '/host/login.json', destination: '/fixture/agent-home/login.json' },
    ],
    command: ['/runtime/madarch', 'fill', 'finish'], runtimeMounts: ['/tmp', '/dev', '/run/fill-fixture-missing'],
  });
  expect(args).toEqual([
    '--unshare-all', '--die-with-parent', '--new-session', '--share-net', '--tmpfs', '/', '--proc', '/proc',
    '--dev', '/dev', '--tmpfs', '/tmp', '--ro-bind', '/dev', '/dev', '--ro-bind', '/tmp', '/tmp',
    '--bind', '/fixture/workspace', '/fixture/workspace', '--bind', '/fixture/agent-home', '/fixture/agent-home',
    '--ro-bind', '/host/madarch', '/runtime/madarch', '--ro-bind', '/host/login.json', '/fixture/agent-home/login.json',
    '--remount-ro', '/', '--chdir', '/fixture/workspace',
    '--', '/runtime/madarch', 'fill', 'finish',
  ]);
});

test('ordinary plugins keep cleared environments and private networking', () => {
  const args = bwrapArguments({
    closureFolder: '/fixture/plugin', workFolder: '/fixture/temp', runtime: '/host/bun',
    limits: { memoryBytes: 1024, cpuPeriodMicros: 100, cpuQuotaMicros: 100, pids: 1 },
    entry: 'index.ts', emptyRoot: true,
  }, {
    bwrap: '/host/bwrap', seccompFile: '/fixture/seccomp', syncFd: 3, seccompFd: 4, rootUid: undefined,
    runtime: { mounts: [], environment: {}, nixLd: false, problems: [] },
  });
  expect(args).toContain('--clearenv');
  expect(args).not.toContain('--share-net');
});

test('the server retains the command schemas and validates before calling the unit port', async () => {
  const calls: unknown[] = [];
  const commands = fillCommands({
    contract: EMPTY_CONTRACT, revision: 'fixture', relations: [], canRetract: false, canAsk: true,
    async execute(name, input) {
      calls.push([name, input]);
      return { requestedStatus: 'complete', effectiveStatus: 'complete', acceptedCount: 0, rejectedCount: 0, retractions: { applied: 0, dropped: 0 } };
    },
  });
  const app = new Hono();
  mountOperations(app, {
    audience: 'attempt', permissions: ['submit', 'discover'],
    read: async () => { throw new Error('Unexpected graph read'); },
    attempt: { run: 'fixture', unit: 'stage/unit', commands },
  });
  const post = (route: string, input: unknown) =>
    app.request(route, { method: 'POST', body: JSON.stringify(input) });
  const path = '/api/fill-runs/fixture/units/stage%2Funit';
  const target = { kind: 'fixture', key: { field: 'key' } };
  expect((await post(path + '/open-question', { target, question: 'é'.repeat(513) })).status).toBe(400);
  expect((await post(path + '/finish', { status: 'complete', unexpected: true })).status).toBe(400);
  expect((await post(path + '/finish', { status: 'partial' })).status).toBe(400);
  const wrong = await post('/api/fill-runs/fixture/units/other/finish', { status: 'complete' });
  expect(wrong.status).toBe(409);
  expect((await wrong.json()).error).toMatchObject({ code: 'ATTEMPT_MISMATCH', path: '/unit' });
  expect((await post(path + '/finish', { status: 'complete' })).status).toBe(200);
  expect(calls).toEqual([['finish_fill', { status: 'complete' }]]);
});
