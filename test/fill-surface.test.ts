import { fixtureCliToken, serveCliFixture } from './cli-credential.js';
import { expect, spyOn, test } from 'bun:test';
import { Hono } from 'hono';
import { mountOperations } from '../src/server/operations.js';
import stepSchema from './fixtures/fill-step.openapi.json';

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
      fillRunStatus: async () => null,
      fillRunStepChanges: async () => null,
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
  app.get('/api/fill-runs/:run/status', context => {
    requests.push(context.req.path);
    const final = requests.length === 3;
    return context.json({ run: { phase: final ? 'succeeded' : 'running', final } });
  });
  const server = serveCliFixture(app.fetch);
  try {
    const cli = Bun.spawn([process.execPath, 'scripts/madarch.ts', 'fill', 'start', '--api-url', server.url.origin, '--wait', '--json'], {
      stdout: 'pipe', stderr: 'pipe', env: { ...process.env, MADARCH_TOKEN: fixtureCliToken },
    });
    const [code, stdout, stderr] = await Promise.all([cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text()]);
    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ runId: 'queued-run' });
    expect(requests).toEqual(['start', '/api/fill-runs/queued-run/status', '/api/fill-runs/queued-run/status']);
  } finally {
    await server.stop(true);
  }
});

test('the public plan and named run have the same step schema', async () => {
  const app = new Hono();
  mountOperations(app, {
    audience: 'published', permissions: ['read', 'discover', 'fill'],
    read: async () => { throw new Error('Unexpected graph read'); },
  });
  const response = await app.request('/api/openapi.json');
  expect(response.status).toBe(200);
  const { components: { schemas } } = await response.json();
  const plan = schemas['fill.plan.output'].properties.plan;
  const run = schemas['fill.show.output'].properties.run;
  expect(plan.required).toContain('steps');
  expect(run.required).toContain('steps');
  expect(plan.properties.steps.items).toEqual(stepSchema);
  expect(run.properties.steps.items).toEqual(stepSchema);
});

test('fill plan and fill show preserve the server steps in CLI JSON output', async () => {
  const app = new Hono();
  const steps = [{ stepKey: '["fixture","root"]', dependsOn: [], state: 'pending', forecast: { state: 'plan', cause: 'No earlier result.' } }];
  app.post('/api/fill-plans', context => context.json({ plan: { steps } }));
  app.get('/api/fill-runs/:run', context => context.json({ run: { steps } }));
  const { main } = await import('../src/product/cli.js');
  const server = serveCliFixture(app.fetch);
  const log = spyOn(console, 'log').mockImplementation(() => undefined);
  const savedToken = process.env.MADARCH_TOKEN;
  process.env.MADARCH_TOKEN = fixtureCliToken;
  try {
    for (const [command, result] of [[['plan'], 'plan'], [['show', 'fixture'], 'run']] as const) {
      log.mockClear();
      expect(await main(['fill', ...command, '--api-url', server.url.origin, '--json'])).toBe(0);
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.parse(log.mock.calls[0]![0])).toEqual({ [result]: { steps } });
    }
  } finally {
    if (savedToken === undefined) delete process.env.MADARCH_TOKEN;
    else process.env.MADARCH_TOKEN = savedToken;
    log.mockRestore();
    await server.stop(true);
  }
});
