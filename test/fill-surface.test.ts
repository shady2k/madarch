import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { mountOperations } from '../src/server/operations.js';

test('fill start queues once, exposes its accepted status, and reads history by path', async () => {
  const app = new Hono();
  let presses = 0;
  mountOperations(app, {
    audience: 'published', permissions: ['read', 'discover', 'fill'],
    read: async () => { throw new Error('Unexpected graph read'); },
    fill: {
      folder: '/unused',
      startFill: async () => {
        presses++;
        return { started: true, runId: 'run-1', fill: { state: 'running' } };
      },
      resolveFillTargets: async () => { throw new Error('Unexpected selection'); },
      fillPlan: async () => { throw new Error('Unexpected plan'); },
      fillRuns: async () => [],
      controlFillRun: async () => ({ ok: true, runId: 'run-1' }),
      resumeFillRun: async () => ({ ok: true, runId: 'run-1', applied: true, afterTokens: 100 }),
      finishFillRunPartial: async () => ({ ok: true, runId: 'run-1', state: 'completed_partial', skipped: [] }),
    },
  });
  const start = (headers: Record<string, string> = {}) => app.request('/api/fill-runs', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}',
  });
  expect((await start({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  const accepted = await start();
  expect(accepted.status).toBe(202);
  expect(await accepted.json()).toMatchObject({ runId: 'run-1' });
  expect((await app.request('/api/fill-runs/run-1')).status).toBe(404);
  expect((await app.request('/api/fill-runs?run=run-1')).status).toBe(400);
  expect(presses).toBe(1);
});

test('fill start --wait submits one request and only reads the returned run', async () => {
  const app = new Hono();
  const requests: string[] = [];
  app.post('/api/fill-runs', context => {
    requests.push('start');
    return context.json({ runId: 'queued-run', fill: { state: 'running' } }, 202);
  });
  app.get('/api/fill-runs/:run', context => {
    requests.push(context.req.param('run'));
    return context.json({ run: { phase: 'succeeded', final: true } });
  });
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch });
  try {
    const cli = Bun.spawn([process.execPath, 'scripts/madarch.ts', 'fill', 'start', '--api-url', server.url.origin, '--wait', '--json'], {
      stdout: 'pipe', stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text()]);
    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ runId: 'queued-run' });
    expect(requests).toEqual(['start', 'queued-run']);
  } finally {
    await server.stop(true);
  }
});
