/// <reference lib="dom" />
import { browserFetch, browserGoto } from './browser-session.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import { resolveBrowserExecutable } from '../scripts/chromium.js';
import type { StartedServer } from '../src/server/http.js';
import { startPreparedServer } from './prepared-server.js';
import { makeProduct } from './knowledge-fixture.js';

/**
 * Reader acceptance in the built app over a real server and Chromium: the entity catalogue's current row draws its outline
 * whole inside the column at 1150 and 390 px in both themes, its selection address types without a page load, and the
 * template Problems and Logs pages stand where the frame's hand-written fallbacks used to (ALX-3183). Run with
 * MADARCH_WIKI_E2E=1 after building wiki/app.
 */
const ROOT = new URL('..', import.meta.url).pathname;
const APP = join(ROOT, 'wiki', 'app', 'dist');
const enabled = process.env.MADARCH_WIKI_E2E === '1';
const runDescribe = enabled ? describe.serial : describe.skip;
if (!enabled) console.info('Wiki catalogue E2E tests skipped: set MADARCH_WIKI_E2E=1 after building wiki/app to run them.');

/** A product with one commit, so the server seeds the starter set and its catalogue declares every kind. */
function buildProduct(root: string): string {
  const repository = join(root, 'repo');
  mkdirSync(join(repository, 'src'), { recursive: true });
  writeFileSync(join(repository, 'README.md'), '# Shop\n\nA catalogue fixture.\n');
  writeFileSync(join(repository, 'src', 'pay.ts'), 'export function pay(): number { return 1; }\n');
  const env = {
    PATH: process.env.PATH ?? '',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  for (const args of [['init', '--quiet', '--initial-branch=main'], ['add', '-A'], ['commit', '--quiet', '-m', 'Fixture']]) {
    const result = execFileSync('git', args, { cwd: repository, env, encoding: 'utf8' });
    if (result === undefined) throw new Error(`git ${args.join(' ')} failed in ${repository}`);
  }
  return makeProduct(root, 'shop', repository, 'shop');
}

interface Outline {
  state: 'visible' | 'none';
  width: number;
  offset: number;
  item: { left: number; right: number; top: number; bottom: number };
  nav: { left: number; right: number; top: number; bottom: number };
}

runDescribe('the catalogue in the built app (real server and Chromium)', () => {
  let root: string | undefined;
  let previousHome: string | undefined;
  let server: StartedServer | undefined;
  let browser: Browser | undefined;

  beforeAll(async () => {
    if (!existsSync(join(APP, 'index.html'))) throw new Error(`Built wiki app is missing: ${join(APP, 'index.html')}`);
    root = mkdtempSync(join(tmpdir(), 'madarch-catalogue-e2e-'));
    const product = buildProduct(root);
    // The reader's role lives in madarch's own settings: the first-run card would otherwise stand over the page.
    const madarchHome = join(root, 'madarch-home');
    mkdirSync(madarchHome, { recursive: true });
    writeFileSync(join(madarchHome, 'settings.json'), JSON.stringify({ role: 'everything', roleAsked: true }));
    previousHome = process.env.MADARCH_HOME;
    process.env.MADARCH_HOME = madarchHome;
    server = await startPreparedServer({
      productFolder: product,
      appFolder: APP,
      port: 0,
      host: '127.0.0.1',
      knowledgeRoot: join(root, 'store'),
      log: () => undefined,
      errorLog: (line) => console.error(line),
    });
    // The first answer seeds the starter set the catalogue lists.
    const seeded = await browserFetch(`${server.url}/api/status`);
    if (seeded.status !== 200) throw new Error(`the status answer was ${seeded.status}`);
    browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox'] });
  }, 120_000);

  afterAll(async () => {
    if (process.env.MADARCH_HOME === root) delete process.env.MADARCH_HOME;
    if (previousHome !== undefined) process.env.MADARCH_HOME = previousHome;
    await browser?.close();
    await server?.stop();
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  });

  /** The catalogue at one window and theme, in Russian, with the waiting for the page settled. */
  async function open(width: number, height: number, scheme: 'light' | 'dark'): Promise<Page> {
    const page = await browser!.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await page.evaluateOnNewDocument(() => localStorage.setItem('madarch-wiki-language', 'ru'));
    await browserGoto(page, `${server!.url}/p/catalogue`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=catalogue-page]', { timeout: 30_000 });
    return page;
  }

  /** The active row's outline and the visible box of the list that clips it, read in the drawer at a phone's width. */
  async function outlineOf(page: Page, phone: boolean): Promise<Outline> {
    if (phone) {
      await page.click('.shell-menu');
      await page.waitForSelector('[data-testid=phone-nav] [data-testid=nav-catalogue]', { timeout: 10_000 });
    }
    return await page.evaluate((narrow: boolean) => {
      const scope: ParentNode = narrow ? document.querySelector('[data-testid=phone-nav]')! : document;
      const active = scope.querySelector('a[aria-current="page"]')!;
      const nav = scope.querySelector('[data-testid=nav-scroll]')!;
      const style = getComputedStyle(active);
      const width = Number.parseFloat(style.outlineWidth);
      const offset = Number.parseFloat(style.outlineOffset);
      const rect = active.getBoundingClientRect();
      const box = nav.getBoundingClientRect();
      const round = (value: { left: number; right: number; top: number; bottom: number }) => ({ left: value.left, right: value.right, top: value.top, bottom: value.bottom });
      return { state: (style.outlineStyle === 'none' || width === 0 ? 'none' : 'visible') as 'none' | 'visible', width, offset, item: round(rect), nav: round(box) };
    }, phone);
  }

  /**
   * The owner's P0 of 07.12.2026 (ALX-3122) in a real browser: a word typed letter by letter keeps the focus, the table and
   * the page's reads, and the slice the address carries answers the navigation's link, Back and forward.
   */
  test('a word typed into the catalogue answers letter by letter without a read, and the address answers Back and forward (ALX-3122)', async () => {
    const page = await browser!.newPage();
    await page.setViewport({ width: 1150, height: 900, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('madarch-wiki-language', 'ru'));
    await browserGoto(page, `${server!.url}/p/catalogue`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="catalogue-page"]', { timeout: 30_000 });
    try {
      // Every operation the page sends while the reader types is one too many: the point of the change.
      let reads = 0;
      page.on('request', (request) => { if (request.url().includes('/graphql')) reads += 1; });
      // The areas stand collapsed: a search that finds kinds mounts the areas that hold them.
      const word = 'Файл';
      await page.click('[data-testid="catalogue-search"]');
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'catalogue-search', { timeout: 20_000 });
      await page.keyboard.type(word[0]!);
      // The address says the box took the letter: the page is the one being read, and the reader types into it.
      await page.waitForFunction(() => new URLSearchParams(window.location.search).get('q') === 'Ф', { timeout: 20_000 });
      await page.waitForSelector('[data-testid="catalogue-kinds"]', { timeout: 20_000 });
      // The page and the box the reader types in are the elements a remount would replace: the areas' own blocks come and
      // go with the kinds a word matches, and that is the page drawing, not a page load.
      await page.evaluate(() => {
        (document.querySelector('[data-testid="catalogue-page"]') as HTMLElement).dataset.e2eKeep = 'kept';
        (document.querySelector('[data-testid="catalogue-search"]') as HTMLElement).dataset.e2eKeep = 'kept';
      });
      expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('catalogue-search');
      for (let at = 2; at <= word.length; at += 1) {
        await page.keyboard.type(word[at - 1]!);
        const expected = word.slice(0, at);
        await page.waitForFunction((wanted) => (document.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value === wanted, {}, expected);
        const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        expect(focused).toBe('catalogue-search');
      }
      const typed = await page.evaluate(() => ({
        page: (document.querySelector('[data-testid="catalogue-page"]') as HTMLElement | null)?.dataset.e2eKeep ?? null,
        search: (document.querySelector('[data-testid="catalogue-search"]') as HTMLElement | null)?.dataset.e2eKeep ?? null,
        rows: document.querySelectorAll('[data-testid="catalogue-kind"]').length,
        value: (document.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value,
        query: new URLSearchParams(window.location.search).get('q'),
      }));
      // The same page and the same box stand, the word is there, and the address carries it: no page load between letters.
      expect(typed.page).toBe('kept');
      expect(typed.search).toBe('kept');
      expect(typed.rows).toBeGreaterThan(0);
      expect(typed.value).toBe('Файл');
      expect(typed.query).toBe('Файл');
      expect(reads).toBe(0);
      // The navigation's own catalogue link returns the whole catalogue, and Back brings the word back; neither asks the
      // page again.
      await page.click('[data-testid="nav-catalogue"]');
      await page.waitForFunction(() => (document.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value === '', {}, null);
      await page.goBack();
      await page.waitForFunction(() => (document.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value === 'Файл', {}, null);
      await page.goForward();
      await page.waitForFunction(() => (document.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value === '', {}, null);
      expect(reads).toBe(0);
    } finally {
      await page.close();
    }
  }, 120_000);

  test('the catalogue’s selection address types a search without a page load, and keeps its own path (ALX-3122)', async () => {
    const page = await browser!.newPage();
    await page.setViewport({ width: 1150, height: 900, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('madarch-wiki-language', 'ru'));
    try {
      await browserGoto(page, `${server!.url}/p/catalogue?select=1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="catalogue-page"]', { timeout: 30_000 });
      let reads = 0;
      page.on('request', (request) => { if (request.url().includes('/graphql')) reads += 1; });
      await page.evaluate(() => { (document.body as HTMLElement).dataset.e2eKeep = 'kept'; });
      await page.click('[data-testid="catalogue-search"]');
      await page.keyboard.type('Файл');
      await page.waitForFunction(() => new URLSearchParams(window.location.search).get('q') === 'Файл', {}, null);
      const held = await page.evaluate(() => ({
        keep: (document.body as HTMLElement).dataset.e2eKeep ?? null,
        path: window.location.pathname,
        value: (document.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value,
      }));
      expect(held.keep).toBe('kept');
      expect(held.path).toBe('/p/catalogue');
      expect(held.value).toBe('Файл');
      expect(reads).toBe(0);
    } finally {
      await page.close();
    }
  }, 120_000);

  for (const [width, height, phone] of [[1150, 900, false], [390, 844, true]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`the active sidebar row draws its outline whole inside the visible column at ${width} px, ${scheme}`, async () => {
        const page = await open(width, height, scheme);
        try {
          const outline = await outlineOf(page, phone);
          expect(outline.state).toBe('visible');
          expect(outline.width).toBeGreaterThan(0);
          // The outline is drawn inside the row, and the row's box, with that line, stands inside the list's clip.
          const left = outline.item.left - outline.offset - outline.width;
          const right = outline.item.right + outline.offset + outline.width;
          const top = outline.item.top - outline.offset - outline.width;
          const bottom = outline.item.bottom + outline.offset + outline.width;
          expect(left).toBeGreaterThanOrEqual(outline.nav.left);
          expect(right).toBeLessThanOrEqual(outline.nav.right);
          expect(top).toBeGreaterThanOrEqual(outline.nav.top);
          expect(bottom).toBeLessThanOrEqual(outline.nav.bottom);
          // An inactive row carries no line at all.
          const inactive = await page.evaluate((narrow: boolean) => {
            const scope: ParentNode = narrow ? document.querySelector('[data-testid=phone-nav]')! : document;
            const row = scope.querySelector('[data-testid=nav-home]')!;
            const style = getComputedStyle(row);
            return { current: row.classList.contains('nav-current'), width: style.outlineWidth, style: style.outlineStyle };
          }, phone);
          expect(inactive.current).toBe(false);
          expect(inactive.style === 'none' || inactive.width === '0px').toBe(true);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
  // The pages the product's own templates draw (ALX-3183): with the frame's hand-written fallbacks gone, the `problems`
  // and `logs` templates of the product must answer in the built app — at their addresses and through the sidebar.
  test('the template Problems and Logs pages stand in the built app, and the sidebar walks to Problems', async () => {
    const page = await browser!.newPage();
    await page.setViewport({ width: 1150, height: 900, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('madarch-wiki-language', 'en'));
    const failures: string[] = [];
    page.on('pageerror', (error) => { failures.push(String(error)); });
    page.on('console', (message) => { if (message.type() === 'error') failures.push(message.text()); });
    try {
      await browserGoto(page, `${server!.url}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="nav-problems"]', { timeout: 30_000 });
      await page.click('[data-testid="nav-problems"]');
      await page.waitForSelector('[data-testid="problems-page"]', { timeout: 30_000 });
      expect(new URL(page.url()).pathname).toBe('/p/problems');
      // The template's own header and listing: the frame writes no findings page beside it.
      expect(await page.$eval('[data-testid="page-title"]', (one) => one.textContent)).toBe('Problems');
      expect(await page.$('[data-testid="wiki-error"]')).toBeNull();
      // The Logs template answers at its own address, drawn by the kit's log viewer.
      await browserGoto(page, `${server!.url}/p/logs`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="logs-page"]', { timeout: 30_000 });
      expect(await page.$eval('[data-testid="page-title"]', (one) => one.textContent)).toBe('Logs');
      expect(await page.$('[data-testid="wiki-error"]')).toBeNull();
      expect(failures).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);

});
