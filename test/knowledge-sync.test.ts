/**
 * Sync in the top bar (madarch-u3vw2): the one refresh the wiki has, and what it changed. The fill of the generated
 * training repository is the real one; the product's three Markdown pages stand as an agent wrote them. One commit then
 * changes a grounded function, adds another, and edits a glossary definition. The status the Sync button reads names
 * the pages the run changed — the file, both functions, the statement's owning page and the glossary term's document
 * page — by the titles their own pages show, and every page it names answers at its address.
 */
import { browserFetch } from './browser-session.js';
import { afterAll, beforeAll, describe as bunDescribe, expect, test as bunTest } from 'bun:test';
import { skippedBecauseOutOfWorkflow } from './fill-skip-list.js';

// The case reads a stage out of this step's list: it comes back with that stage's step (test/fill-skip-list.ts).
const skippedSuite = skippedBecauseOutOfWorkflow(import.meta.path);
const describe = bunDescribe.skipIf(skippedSuite !== undefined);
const test = bunTest.skipIf(skippedSuite !== undefined);
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StartedServer } from '../src/server/http.js';
import { startPreparedServer } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { PAY, SAMPLE_IDENTITY, generateTrainingRepository, makeProduct, recordKey, writeSamplePages } from './knowledge-fixture.js';

const env = gitEnv(SAMPLE_IDENTITY);
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
const PAYMENT_SERVICE = 'services/payments/src/domain/payment-service.ts';

let work: string;
let server: StartedServer;

const get = async (path: string): Promise<{ status: number; body: any }> => {
  const response = await browserFetch(`${server.url}${path}`);
  const text = await response.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body };
};

/** Presses the refresh the Sync button presses and waits for its end; answers the status it ended on. */
async function refresh(product: string): Promise<any> {
  const press = await browserFetch(`${server.url}/products/${product}/api/fill-runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect(press.status).toBe(202);
  let status: any;
  for (let tries = 0; tries < 900; tries += 1) {
    status = (await get(`/products/${product}/api/status`)).body;
    if (status.fill.state !== 'running' && status.writer.state !== 'running' && status.writer.state !== 'waiting') break;
    await new Promise((rest) => setTimeout(rest, 250));
  }
  if (status === undefined || status.fill.state === 'running') throw new Error('the fill of the training repository did not end within 225 s');
  // The pages the run changed are recorded when it ends, in a notify of their own: wait a little for the status that has them.
  for (let grace = 0; grace < 40 && status.fill.state === 'done' && status.fill.changed === undefined; grace += 1) {
    await new Promise((rest) => setTimeout(rest, 250));
    status = (await get(`/products/${product}/api/status`)).body;
  }
  return status;
}

beforeAll(async () => {
  if (skippedSuite !== undefined) return;
  work = mkdtempSync(join(tmpdir(), 'madarch-knowledge-sync-'));
  const repository = generateTrainingRepository(join(work, 'training'));
  const home = join(work, 'home');
  mkdirSync(home);
  const folder = makeProduct(home, 'shop', repository, 'training');
  writeSamplePages(folder);
  // A page whose statement is grounded in the function this test changes, but which names no relation to it: only the
  // statement's own owning page says the page changed.
  writeFileSync(join(folder, 'docs/domains/checkout.md'), `---
id: domain:checkout
kind: domain
title: Checkout
producer: agent
---
Checkout asks the payment service to take the card's amount.[^1]

[^1]: [pay](madarch:${PAY})
`);
  // A page's title comes from its kind (`title: name`), never from the label: a symbol labelled `PaymentService.pay`
  // is called `pay`, and the changed-page list must say what its page says.
  const kindsFile = join(folder, 'madarch/kinds/code/structure/code.symbol.yaml');
  const kinds = readFileSync(kindsFile, 'utf8');
  writeFileSync(kindsFile, kinds.replace('\n', '\ntitle: name\n'));
  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>app</title><div id="root"></div>');
  server = await startPreparedServer({ productHome: home, appFolder: app, port: 0, knowledgeRoot: join(work, 'store'), log: () => undefined, errorLog: () => undefined });
  await browserFetch(`${server.url}/products/shop/api/status`);
}, 120_000);

afterAll(async () => {
  if (skippedSuite !== undefined) return;
  await server.stop();
  rmSync(work, { recursive: true, force: true });
}, 60_000);

describe('the sync of the training product', () => {
  test('the first fill lists the pages it wrote, an unchanged refresh changes nothing, and one commit names its code pages, the statement\'s owning page and the changed glossary term', async () => {
    const first = await refresh('shop');
    expect(first.fill.state).toBe('done');
    const firstChanged: { id: string; title: string }[] = first.fill.changed;
    expect(Array.isArray(firstChanged)).toBe(true);
    // The first fill wrote every page the product has: the three Markdown pages, the code's pages and the document
    // passages, each named by the durable id its page opens at.
    expect(firstChanged.map((page) => page.id)).toEqual(expect.arrayContaining(['product:shop', 'domain:payment', PAY]));
    expect(firstChanged.some((page) => page.id.startsWith('doc:'))).toBe(true);
    const order = firstChanged.find((page) => page.id.startsWith('doc:') && page.title === 'Order');
    expect(order).toBeDefined();
    const missing: string[] = [];
    for (const page of firstChanged) {
      expect(page.title.length).toBeGreaterThan(0);
      if ((await get(`/products/shop/api/page?id=${encodeURIComponent(page.id)}`)).status !== 200) missing.push(page.id);
    }
    expect(missing).toEqual([]);

    const unchanged = await refresh('shop');
    expect(unchanged.fill).toMatchObject({ state: 'done', changed: [] });

    // One commit: a document definition changes, a function changes (its statement's ground moves) and another is
    // added, both in a file the sample pages stand on.
    const glossary = join(work, 'training', 'docs/glossary.md');
    const glossaryText = readFileSync(glossary, 'utf8');
    writeFileSync(glossary, glossaryText.replace('- **Order** - one purchase: its lines, prices and a status.', '- **Order** - one purchase: its lines, prices, status and who bought it.'));
    const file = join(work, 'training', PAYMENT_SERVICE);
    const source = readFileSync(file, 'utf8').replace('  async pay(request: PayRequest): Promise<Payment> {\n', '  async pay(request: PayRequest): Promise<Payment> {\n    // A note added by the sync test.\n');
    writeFileSync(file, `${source}\nexport function refundNotes(): string {\n  return "refunds are noted";\n}\n`);
    git(join(work, 'training'), 'add', '.');
    git(join(work, 'training'), '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Note the refund policy in the code');

    const after = await refresh('shop');
    expect(after.fill.state).toBe('done');
    const changed: { id: string; title: string }[] = after.fill.changed;
    const ids = changed.map((page) => page.id);
    expect(ids).toContain(recordKey('code.file', PAYMENT_SERVICE));
    expect(ids).toContain(recordKey('code.symbol', `${PAYMENT_SERVICE}#refundNotes`));
    expect(ids).toContain(recordKey('code.symbol', `${PAYMENT_SERVICE}#PaymentService.pay`));
    // The statement's ground changed, so its statement was touched; its owning page is named through statement-of.
    expect(ids).toContain('domain:checkout');
    // A document-derived page is a page too: the changed glossary definition is its durable document id, not a graph key.
    expect(ids).toContain(order!.id);
    expect(ids).not.toContain(recordKey('code.file', 'package.json'));
    // A refresh names the pages it changed, not every page of the product.
    const total = after.kinds.reduce((sum: number, kind: { count: number }) => sum + kind.count, 0);
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.length).toBeLessThan(total);
    // Every page the button lists opens at its address, with the title the list shows.
    for (const page of changed) {
      const opened = await get(`/products/shop/api/page?id=${encodeURIComponent(page.id)}`);
      expect(opened.status).toBe(200);
      expect(opened.body.title).toBe(page.title);
    }
  }, 900_000);
});
