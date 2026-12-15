/// <reference lib="dom" />
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer, { type Browser, type HTTPRequest, type Page } from 'puppeteer';
import { resolveBrowserExecutable } from '../scripts/chromium.js';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { publishValidatedManifests, readPublishedManifest, validateProductManifests } from '../src/graph/manifest-publication.js';
import { personBinding } from '../src/graph/system-installation.js';
import { changeWork } from '../src/graph/work-commands.js';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { createDraft } from '../src/product/draft.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import type { StartedServer } from '../src/server/http.js';
import { browserFetch, browserGoto } from './browser-session.js';
import { gitEnv } from './git-env.js';
import { commitProduct, SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { startPreparedServer } from './prepared-server.js';

const enabled = process.env.MADARCH_WIKI_E2E === '1';
const appFolder = new URL('../wiki/app/dist', import.meta.url).pathname;
const content = '[data-testid="page-content"]';
const shell = '[data-testid="shell-content"]';
const cardRead = (request: HTTPRequest): boolean => request.url().endsWith('/graphql') && (request.postData()?.includes('s_comments') ?? false);

async function open(browser: Browser, url: string, selector: string, text: string): Promise<Page> {
  const page = await browser.newPage();
  await page.setViewport({ width: 1150, height: 500 });
  await page.evaluateOnNewDocument(() => localStorage.setItem('madarch-wiki-language', 'en'));
  await browserGoto(page, url, { waitUntil: 'domcontentloaded' });
  try {
    await page.waitForFunction((target, expected) => document.querySelector(target)?.textContent?.includes(expected), { timeout: 15_000 }, selector, text);
    return page;
  } catch (error) {
    const shown = await page.evaluate(() => document.body.innerText.slice(0, 1_200));
    throw new Error(`${url} did not show ${JSON.stringify(text)} in ${selector}. Page text was ${JSON.stringify(shown)}.`, { cause: error });
  }
}

test.skipIf(!enabled)('a committed related entity refreshes the built wiki in place in Chromium', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-wiki-live-refresh-'));
  const previousHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = home;
  const env = gitEnv({ ...SAMPLE_IDENTITY, MADARCH_HOME: home });
  const knowledgeRoot = knowledgeRootOf(home);
  let server: StartedServer | undefined;
  let browser: Browser | undefined;
  let owner: DatabaseOwner | undefined;
  try {
    const template = {
      ...starterTemplateOf('everything')!,
      id: 'wiki-live-refresh',
      kinds: ['task', 'native-task', 'feature', 'comment', 'work-reservation', 'work-order-exception', 'person'],
    };
    const draft = createDraft({ home, name: 'live-refresh', template: template.id, templates: [template], gitEnv: env });
    if (draft.outcome !== 'created') throw new Error(`${home}:1: ${JSON.stringify(draft)}`);
    // Keep the home projection small and make the card's disclosure part of the fixture's contract.
    writeFileSync(join(draft.folder, 'templates', 'home.yaml'), `template: home
sections:
  - id: header
    component: header
    on: root
    query: |
      home { id label }
    params:
      productTitle: true
  - id: comments
    component: fact
    on: root
    title: { en: Published comments }
    query: |
      allCommentAggregate { count }
    params:
      kind: comment
      display: number
`);
    const taskTemplate = join(draft.folder, 'templates', 'native-task.yaml');
    writeFileSync(taskTemplate, readFileSync(taskTemplate, 'utf8').replace('    component: details\n', '    component: details\n    collapsed: true\n'));
    commitProduct(draft.folder, 'Configure the live refresh fixture pages');
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ role: 'everything', roleAsked: true }));
    server = await startPreparedServer({
      productHome: home, appFolder, knowledgeRoot, env, fillProcess: false, port: 0, host: '127.0.0.1',
      log: () => undefined, errorLog: line => console.error(line),
    });
    owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(draft.folder, knowledgeRoot)), connectOnly: true });
    const validated = validateProductManifests(draft.folder);
    if (!validated.ok) throw new Error(JSON.stringify(validated.findings));
    if (validated.value === undefined) throw new Error(`${draft.folder}:1: missing fixture catalogue`);
    await publishValidatedManifests(owner, validated.value);
    const base = `${server.url}/products/live-refresh`;
    const request = (path: string, body: object) => browserFetch(base + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const title = 'A task that stays open';
    const created = await request('/api/work', { title, words: 'The original request stays visible.' });
    expect(created.status, await created.clone().text()).toBe(201);
    const task = await created.json() as { id: string; uid: string };
    const manifest = await readPublishedManifest(owner);
    if (manifest === undefined) throw new Error(`${draft.folder}:1: missing published catalogue`);
    const actor = await personBinding(owner, graphContractOf(manifest), SAMPLE_IDENTITY.GIT_AUTHOR_NAME);
    browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox'] });
    const count = '[data-section="comments"] [data-testid="fact-number"]';
    const homePage = await open(browser, base + '/', count, '0');
    const events: string[] = [];
    const stream = await homePage.createCDPSession();
    await stream.send('Network.enable');
    stream.on('Network.eventSourceMessageReceived', event => events.push(event.data));
    const card = await open(browser, `${base}/e/native-task/${encodeURIComponent(task.uid)}`, 'main h1', title);
    const root = await card.$(content);
    let cardReads = 0;
    let held: HTTPRequest | undefined;
    let delay = false;
    await card.setRequestInterception(true);
    card.on('request', request => {
      if (cardRead(request)) {
        cardReads += 1;
        if (delay && held === undefined) { held = request; return; }
      }
      void request.continue();
    });

    const staged = Promise.withResolvers<void>();
    const discard = Promise.withResolvers<void>();
    const rollback = new Error('Discard the open fixture transaction');
    const transaction = owner.transaction('write', async tx => {
      const sameTransaction: DatabaseOwner = { ...owner!, transaction: async (_kind, read) => await read(tx) };
      await changeWork(sameTransaction, manifest, 'live-refresh', actor, { action: 'add-comment', id: task.uid, text: 'Draft comment' });
      staged.resolve();
      await discard.promise;
      throw rollback;
    }).catch((error: unknown) => { staged.reject(error); return error; });

    try {
      await staged.promise;
      expect(await card.$eval('main', node => node.textContent)).not.toContain('Draft comment');
      expect(await homePage.$eval(count, node => node.textContent)).toBe('0');
    } finally {
      discard.resolve();
    }
    expect(await transaction).toBe(rollback);
    const outside = await request('/graphql', { query: '{ allComment(first: 5) { edges { node { label } } } }' });
    expect(await outside.json()).toEqual({ data: { allComment: { edges: [] } } });
    const commentPath = `/api/work/${task.uid}/comments`;
    const refused = await request(commentPath, { text: '   ' });
    expect(refused.status, await refused.clone().text()).toBe(400);
    // The tabs can finish startup reads while the fixture is writing. Check what they display, then measure the
    // refresh asked for by the next publication from an idle page with its one event stream still open.
    await card.waitForNetworkIdle({ concurrency: 1, idleTime: 350, timeout: 15_000 });
    expect(await card.$eval('main', node => node.textContent)).not.toContain('Draft comment');
    expect(await homePage.$eval(count, node => node.textContent)).toBe('0');
    expect(cardReads).toBe(0);
    expect(events).toEqual([]);
    const readsBeforePublication = cardReads;

    const disclosure = 'main [data-section="details"] summary';
    await card.waitForSelector(disclosure);
    const top = await card.$eval(disclosure, (node, selector) => {
      (node as HTMLElement).click();
      (node as HTMLElement).focus();
      const scroller = document.querySelector<HTMLElement>(selector)!;
      scroller.scrollTop = Math.min(140, scroller.scrollHeight - scroller.clientHeight);
      return scroller.scrollTop;
    }, shell);
    expect(top).toBeGreaterThan(0);
    delay = true;
    const refresh = card.waitForRequest(cardRead, { timeout: 25_000 });
    void refresh.catch(() => undefined);
    const published = await request(commentPath, { text: 'The related comment is published.' });
    expect(published.status, await published.clone().text()).toBe(201);
    try {
      await Promise.all([
        homePage.waitForFunction(selector => document.querySelector(selector)?.textContent === '1', { polling: 100, timeout: 25_000 }, count),
        refresh,
      ]);
    } catch (error) {
      const homeCount = await homePage.$eval(count, node => node.textContent);
      const stored = await request('/graphql', { query: '{ allCommentAggregate { count } }' });
      throw new Error(`The home showed ${JSON.stringify(homeCount)} and the card sent ${String(cardReads - readsBeforePublication)} refresh reads. The graph answered ${await stored.text()}. Events seen after opening were ${JSON.stringify(events)}.`, { cause: error });
    }
    expect(held).toBeDefined();
    const previousContent = await card.$eval('main', node => node.textContent);
    expect(previousContent).toContain('The original request stays visible.');
    expect(previousContent).not.toContain('The related comment is published.');
    expect(await card.$('[data-testid="page-loading-strip"]')).toBeNull();
    const search = '[data-testid="top-search"]';
    await card.type(search, 'Related work');
    delay = false;
    await held!.continue();
    await card.waitForFunction(() => document.querySelector('main')?.textContent?.includes('The related comment is published.'));
    expect(await card.$eval(content, (node, before) => node === before, root)).toBe(true);
    expect(await card.$eval(search, node => ({
      focused: document.activeElement === node,
      value: (node as HTMLInputElement).value,
    }))).toEqual({ focused: true, value: 'Related work' });
    expect(await card.$eval(disclosure, node => node.closest('details')?.open)).toBe(true);
    expect(await card.$eval(shell, node => node.scrollTop)).toBe(top);
    expect(cardReads - readsBeforePublication).toBe(1);
    expect(events.map(event => (JSON.parse(event) as { kinds?: string[] }).kinds)).toEqual([['appliesTo', 'comment', 'comment-author']]);
  } finally {
    await browser?.close();
    await server?.stop();
    await owner?.close();
    if (previousHome === undefined) delete process.env.MADARCH_HOME;
    else process.env.MADARCH_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);
