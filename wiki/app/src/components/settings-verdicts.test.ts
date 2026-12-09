/**
 * The verdicts section's one read (ALX-3426): the saved report, then one bounded page of the rows it names. A reader who
 * leaves the page between the two reads must not leave a promise nobody watches — an answer thrown out of a `then`
 * handler has no handler, and the console said so with `AbortError: signal is aborted without reason`.
 */
import { afterAll, afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/p/settings' });
const { readVerdicts } = await import('./settings.js');
afterAll(() => { GlobalRegistrator.unregister(); });

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const REPORT = {
  file: 'verdicts.json',
  budgets: { itemsPerRun: 7, modelCallsPerRun: 2 },
  cached: true,
  report: {
    generatedAt: '2026-12-09T00:00:00Z',
    validatorVersion: '1',
    totals: { items: 3, valid: 1, invalid: 1, unreviewed: 1 },
    reasons: [],
    byKind: [],
  },
  total: 0,
  offset: 0,
  limit: 100,
  rows: [],
};

const ROWS = { ...REPORT, total: 1, rows: [{ id: 'row-1', role: 'node', kind: 'example.thing', label: 'a.ts', verdict: 'invalid', reason: 'no-path' }] };

/** The answers of one run: the report, then the rows, or a promise held open until the read is aborted. */
function answers(read: 'rows' | 'abort'): void {
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/api/graph-verdicts') && url.searchParams.has('peek')) {
      return Promise.resolve(new Response(JSON.stringify(REPORT), { headers: { 'content-type': 'application/json' } }));
    }
    if (read === 'abort') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('signal is aborted without reason', 'AbortError')));
      });
    }
    return Promise.resolve(new Response(JSON.stringify(ROWS), { headers: { 'content-type': 'application/json' } }));
  }) as unknown as typeof fetch;
}

test('the report and its rows answer as one view', async () => {
  answers('rows');
  const read = await readVerdicts('', 0, new AbortController().signal);
  if (read.view === undefined) throw new Error(`the read answered ${JSON.stringify(read)}`);
  expect(read.view.rows.map((row) => row.id)).toEqual(['row-1']);
  expect(read.view.budgets).toEqual({ itemsPerRun: 7, modelCallsPerRun: 2 });
});

test('a page that leaves between the report and its rows answers a cancellation, never a rejection', async () => {
  answers('abort');
  const controller = new AbortController();
  const pending = readVerdicts('', 0, controller.signal);
  controller.abort();
  expect(await pending).toEqual({ cancelled: true });
});

test('a read that fails while the page stands answers the failure in the reader\'s words', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ code: 'FAILED', message: 'the report is unreadable' }), { status: 500, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  expect(await readVerdicts('', 0, new AbortController().signal)).toEqual({ failure: 'the report is unreadable' });
});
