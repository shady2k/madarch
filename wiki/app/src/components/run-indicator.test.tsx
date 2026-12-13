import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/p/run' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { RunIndicator, useLiveRun } = await import('./run-indicator.js');
await import('../i18n.js');
afterAll(() => { GlobalRegistrator.unregister(); });

function run(state: string) {
  return { runId: 'run-1', revision: 1, state, phase: state === 'completed_partial' ? 'partial' : state === 'cancelled' ? 'stopped' : state, final: ['succeeded', 'completed_partial', 'failed', 'cancelled', 'blocked'].includes(state), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: null, elapsedMs: 10, remainingMs: 0, selected: [], order: [], vertex: null, groups: [], units: [], events: [], records: 0, publishedUnits: 0, agentUsage: null };
}

function productResponse(input: string | URL | Request, runState: string): Response {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/status') return Response.json({ publication: 'published', fill: { state: 'running', runId: 'run-1' } });
  if (url.pathname === '/api/fill-runs/run-1') return Response.json({ run: run(runState) });
  return new Response(null, { status: 404 });
}

/** The frame's read of the live run, drawn as the top bar draws it. */
function Frame(): ReturnType<typeof createElement> {
  const run = useLiveRun('');
  return createElement(RunIndicator, { live: run.live, run: run.run, open: () => undefined });
}

async function render(runState: string): Promise<{ readonly shown: boolean; close: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.append(container);
  globalThis.fetch = (async (input: string | URL | Request) => productResponse(input, runState)) as typeof fetch;
  const root = createRoot(container);
  await act(async () => { root.render(createElement(Frame)); });
  for (let at = 0; at < 10; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const shown = container.querySelector('[data-testid="run-indicator"]') !== null;
  return { shown, close: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

test('the indicator is drawn while the run goes and gone once the run ends', async () => {
  const going = await render('running');
  try { expect(going.shown).toBe(true); } finally { await going.close(); }
  const ended = await render('succeeded');
  try { expect(ended.shown).toBe(false); } finally { await ended.close(); }
});

test('a live run is read on a committed change, never on a timer', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  let requests = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests += 1;
    return productResponse(input, 'running');
  }) as typeof fetch;
  const root = createRoot(container);
  await act(async () => { root.render(createElement(Frame)); });
  for (let at = 0; at < 10; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  try {
    expect(container.querySelector('[data-testid="run-indicator"]')).not.toBeNull();
    const before = requests;
    // A second of a live run: the page's own clock moves, the server is not asked (ALX-2181).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
    expect(requests).toBe(before);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
