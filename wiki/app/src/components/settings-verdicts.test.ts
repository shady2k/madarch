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

/**
 * The answers of one run: the report, then the rows. In `abort` the rows are asked for and held open until the read is
 * abandoned, as a page that leaves while the second read travels — the exact shape that left an uncaught rejection.
 */
function answers(read: 'rows' | 'abort'): { asked: string[]; rowsAsked: Promise<void> } {
  const asked: string[] = [];
  let started: () => void = () => undefined;
  const rowsAsked = new Promise<void>((resolve) => { started = resolve; });
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    asked.push(url.search);
    if (url.searchParams.has('peek')) {
      return Promise.resolve(new Response(JSON.stringify(REPORT), { headers: { 'content-type': 'application/json' } }));
    }
    started();
    if (read === 'abort') {
      return new Promise<Response>((_resolve, reject) => {
        const abort = (): void => reject(new DOMException('signal is aborted without reason', 'AbortError'));
        if (init?.signal?.aborted === true) { abort(); return; }
        init?.signal?.addEventListener('abort', abort);
      });
    }
    return Promise.resolve(new Response(JSON.stringify(ROWS), { headers: { 'content-type': 'application/json' } }));
  }) as unknown as typeof fetch;
  return { asked, rowsAsked };
}

test('the report and its rows answer as one view', async () => {
  answers('rows');
  const read = await readVerdicts('', 0, new AbortController().signal);
  if (read.view === undefined) throw new Error(`the read answered ${JSON.stringify(read)}`);
  expect(read.view.rows.map((row) => row.id)).toEqual(['row-1']);
  expect(read.view.budgets).toEqual({ itemsPerRun: 7, modelCallsPerRun: 2 });
});

test('a page that leaves between the report and its rows answers a cancellation, never a rejection', async () => {
  const { asked, rowsAsked } = answers('abort');
  const controller = new AbortController();
  const pending = readVerdicts('', 0, controller.signal);
  // The page leaves while the *second* read travels: that is the read whose rejection no handler watched.
  await rowsAsked;
  controller.abort();
  expect(await pending).toEqual({ cancelled: true });
  expect(asked).toHaveLength(2);
});

test('a read that fails while the page stands answers the failure in the reader\'s words', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ code: 'FAILED', message: 'the report is unreadable' }), { status: 500, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  expect(await readVerdicts('', 0, new AbortController().signal)).toEqual({ failure: 'the report is unreadable' });
});
