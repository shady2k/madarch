
/**
 * The fill flow on the portal's kit, in a real browser (decision 0036, sections 7 and 8): a product is filled with the
 * disk and git plugins only, no agent and no model, the fill page is opened in Russian, a kind is checked and the run is
 * pressed, and the run page is read once the run ends. The screenshots — 1440 px wide, the reference's width — are
 * written under MADARCH_WIKI_SHOTS (default /work/shots). Run with MADARCH_WIKI_E2E=1 after `bun run build` in
 * `wiki/app`, as an ordinary user, with MADARCH_PLUGIN_SANDBOX=off.
 */
import { browserFetch, browserGoto } from './browser-session.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import { parse, stringify } from 'yaml';
import { resolveBrowserExecutable } from '../scripts/chromium.js';
import type { StartedServer } from '../src/server/http.js';
import { createDraft } from '../src/product/draft.js';
import { starterKindNames } from '../src/knowledge/seed.js';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { startPreparedServer } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY, commitProduct } from './knowledge-fixture.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';

const ROOT = join(import.meta.dir, '..');
const APP = join(ROOT, 'wiki', 'app', 'dist');
const SHOTS = process.env['MADARCH_WIKI_SHOTS'] ?? '/work/shots';
const enabled = process.env['MADARCH_WIKI_E2E'] === '1';
const run = enabled ? describe.serial : describe.skip;
if (!enabled) console.info('The fill flow walk is skipped: set MADARCH_WIKI_E2E=1 after building wiki/app to run it.');

let root = '';
let home = '';
let folder = '';
let server: StartedServer | undefined;
let planServer: StartedServer | undefined;
let emptyServer: StartedServer | undefined;
let browser: Browser | undefined;

/** The page's text, as a person reads it. */
async function textOf(page: Page): Promise<string> {
  return await page.evaluate(() => document.body.textContent ?? '');
}

/** Answers the first-visit role question when this run opens a page on a fresh machine. */
async function settleRole(page: Page): Promise<void> {
  const dialog = await page.waitForSelector('[data-testid="role-first"]', { timeout: 8_000 }).catch(() => null);
  if (dialog === null) return;
  await page.click('[data-testid="role-first-continue"]');
  await page.waitForSelector('[data-testid="role-first"]', { hidden: true, timeout: 30_000 });
}

run('the fill flow on a product filled with disk and git', () => {
  beforeAll(async () => {
    if (!existsSync(join(APP, 'index.html'))) throw new Error(`the built app is missing: ${join(APP, 'index.html')}`);
    root = mkdtempSync(join(tmpdir(), 'madarch-fill-e2e-'));
    home = join(root, 'products');
    const everything = starterTemplateOf('everything')!;
    const kinds = starterKindNames(everything).filter(kind =>
      !starterKindNames({ ...everything, kinds: [kind] }).includes('doc.term'));
    const draft = createDraft({ home, name: 'portal-fill', gitEnv: gitEnv(SAMPLE_IDENTITY),
      templates: [{ ...everything, kinds }],
    });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    folder = draft.folder;
    expect(existsSync(join(folder, 'madarch/kinds/requirements/statement/doc.term.yaml'))).toBe(false);
    // The owner's shape: the disk and git plugins only, no agent and no model.
    useFixturePlugins(folder, ['disk', 'git']);
    // The fixture keeps only the disk and git plugins, so a field no enabled plugin fills is dropped rather than left
    // unfillable: the planner's rule is that a fillable kind has a producer for every field or the agent for it.
    const fileKindFile = join(folder, 'madarch', 'kinds', 'code', 'structure', 'code.file.yaml');
    const fileKind = parse(readFileSync(fileKindFile, 'utf8')) as { fields: { name: string; producers?: string[]; binding?: { plugin?: string } | string }[] };
    const deterministic = (field: { producers?: string[]; binding?: { plugin?: string } | string }): boolean => (field.producers ?? []).some((producer) => producer === 'disk' || producer === 'git')
      || (typeof field.binding === 'string' && (field.binding.startsWith('disk') || field.binding.startsWith('git')))
      || (typeof field.binding === 'object' && field.binding !== null && (field.binding.plugin === 'disk' || field.binding.plugin === 'git'));
    fileKind.fields = fileKind.fields.filter(deterministic);
    writeFileSync(fileKindFile, stringify(fileKind));
    // A little code and a note for the fill to read.
    mkdirSync(join(folder, 'src'), { recursive: true });
    copyFileSync(join(ROOT, 'test/fixtures/observation-relay/repository/relay.ts'), join(folder, 'src', 'relay.ts'));
    // A file past the large-file rule's line bound, so the Problems page has a finding to group.
    writeFileSync(join(folder, 'src', 'large.ts'), Array.from({ length: 700 }, (_, at) => `export const value${String(at)} = ${String(at)};`).join('\n') + '\n');
    writeFileSync(join(folder, 'README.md'), '# Portal fill\n\nA product to fill with disk and git.\n');
    commitProduct(folder, 'A product to fill');
    server = await startPreparedServer({ productFolder: folder, appFolder: APP, port: 0, log: () => undefined, errorLog: () => undefined });
    // A second product keeps the starter's agent plugin: its fill page is the one that shows a plan needing the agent.
    const planHome = join(root, 'agent-products');
    const planDraft = createDraft({ home: planHome, name: 'agent-plan', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (planDraft.outcome !== 'created') throw new Error(JSON.stringify(planDraft));
    commitProduct(planDraft.folder, 'A product whose plan needs the agent');
    planServer = await startPreparedServer({ productFolder: planDraft.folder, appFolder: APP, port: 0, log: () => undefined, errorLog: () => undefined });
    // A product created from scratch and never filled: the owner's critical path from an empty graph.
    const emptyHome = join(root, 'empty-products');
    const emptyDraft = createDraft({ home: emptyHome, name: 'empty-start', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (emptyDraft.outcome !== 'created') throw new Error(JSON.stringify(emptyDraft));
    commitProduct(emptyDraft.folder, 'A product created from scratch');
    emptyServer = await startPreparedServer({ productFolder: emptyDraft.folder, appFolder: APP, port: 0, log: () => undefined, errorLog: () => undefined });
    browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await emptyServer?.stop();
    await planServer?.stop();
    await server?.stop();
    if (root !== '') rmSync(root, { recursive: true, force: true });
  });

  test('the catalogue selects a kind, prepares the plan and runs it', async () => {
    mkdirSync(SHOTS, { recursive: true });
    const page = await browser!.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => { failures.push(String(error)); });
    page.on('console', (message) => { if (message.type() === 'error') failures.push(message.text()); });
    const shotAt = async (name: string, width: number, height: number): Promise<void> => {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.screenshot({ path: join(SHOTS, `${name}-${String(width)}.png`) });
    };
    try {
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.evaluateOnNewDocument(() => { try { window.localStorage.setItem('madarch-wiki-language', 'ru'); } catch { /* no storage */ } });
      await browserGoto(page, `${server!.url}/p/catalogue`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const roleDialog = await page.waitForSelector('[data-testid="role-first"]', { timeout: 15_000 }).catch(() => null);
      if (roleDialog !== null) {
        await shotAt('role-first', 1440, 900);
        await shotAt('role-first', 390, 844);
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await page.click('[data-testid="role-first-skip"]');
        await page.waitForSelector('[data-testid="role-first"]', { hidden: true, timeout: 30_000 });
      }
      await page.waitForSelector('[data-testid="catalogue-page"]', { timeout: 60_000 });
      await page.waitForSelector('[data-testid="catalogue-kind"]', { timeout: 60_000 });
      expect(await page.$('[data-testid="top-search"]')).not.toBeNull();
      expect(await page.$('[data-testid="fill-entry"]')).not.toBeNull();
      const reading = await textOf(page);
      expect(reading).toContain('Каталог сущностей');
      expect(reading).toContain('Выбрать для заполнения');
      expect(await page.$('[data-testid="catalogue-kind-check-code.file"]')).toBeNull();
      expect(reading).toContain('Заполнит:');
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      await shotAt('catalogue-read', 1440, 900);
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      await shotAt('catalogue-read', 390, 844);

      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="catalogue-select"]');
      await page.waitForSelector('[data-testid="catalogue-bottom"]', { timeout: 30_000 });
      await page.$eval('[data-testid="catalogue-kind-check-code.file"]', (element) => (element as HTMLInputElement).click());
      await page.waitForFunction(() => (document.querySelector('[data-testid="catalogue-selected-count"]')?.textContent ?? '').includes('Выбран 1 вид'), { timeout: 30_000 });
      const selected = await textOf(page);
      expect(selected).toContain('Нужно для');
      expect(selected).toContain('добавлено 2 зависимости');
      await page.click('[data-testid="catalogue-show-selected"]');
      await new Promise((resolve) => setTimeout(resolve, 300));
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      await shotAt('catalogue-select', 1440, 900);
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      await shotAt('catalogue-select', 390, 844);

      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="catalogue-prepare"]');
      await page.waitForSelector('[data-testid="prepare-panel"]', { timeout: 60_000 });
      expect(await textOf(page)).toContain('Запустить заполнение');
      await page.click('[data-testid="prepare-run"]');
      await page.waitForFunction(() => window.location.pathname === '/p/run', { timeout: 60_000 });
      await page.waitForSelector('[data-testid="run-indicator"]', { timeout: 60_000 });
      expect(await page.$eval('[data-testid="run-indicator"]', (element) => element.textContent ?? '')).toContain('Идёт заполнение');
      await shotAt('run-going', 1440, 900);
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="run-indicator"]');
      await page.waitForSelector('[data-testid="runs-page"]', { timeout: 30_000 });
      await page.waitForSelector('[data-testid="runs-run"]', { timeout: 30_000 });
      expect(await textOf(page)).toContain('Файлы');
      await shotAt('runs-live', 1440, 900);
      await shotAt('runs-live', 390, 844);

      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="runs-run"] a');
      await page.waitForSelector('[data-testid="fill-run-page"]', { timeout: 60_000 });
      await page.waitForFunction(() => {
        const state = document.querySelector('[data-testid="fill-run-page"]')?.getAttribute('data-state') ?? '';
        return state !== '' && !['created', 'planning', 'running', 'pausing', 'cancelling'].includes(state);
      }, { timeout: 300_000 });
      const result = await textOf(page);
      expect(result).not.toContain('/work/');
      expect(result).not.toMatch(/\b[0-9a-f]{40}\b/u);
      // The run is over: the live indicator is gone, and the frame's navigation has the kinds the run published.
      await page.waitForFunction(() => document.querySelector('[data-testid="run-indicator"]') === null, { timeout: 30_000 });
      await page.waitForFunction(() => {
        const labels = [...document.querySelectorAll('[data-testid="nav-kind"]')].map((one) => one.textContent ?? '');
        return labels.some((one) => one.includes('Файлы')) && labels.some((one) => one.includes('Папки'));
      }, { timeout: 30_000 });
      await page.screenshot({ path: join(SHOTS, 'run-ru.png') });
      // The home after the fill: the product's own name, its repositories and what the graph holds; no first-run card,
      // no separate search section and no raw kind table.
      await browserGoto(page, `${server!.url}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="page-title"]', { timeout: 60_000 });
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      expect(await page.$('[data-testid="first-run"]')).toBeNull();
      expect(await page.$('[data-testid="page-search"]')).toBeNull();
      await shotAt('home-filled', 1440, 900);
      await shotAt('home-filled', 390, 844);
      // A file page: the title is the file's name, its path stands under it, and its tabs are the page's own.
      const foundFiles = await (await browserFetch(`${server!.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ allCodeFile(first: 1) { edges { node { id path } } } }' }) })).json() as { data?: { allCodeFile?: { edges?: { node?: { id?: string; path?: string } }[] } } };
      const file = foundFiles.data?.allCodeFile?.edges?.[0]?.node;
      if (file?.id !== undefined) {
        await browserGoto(page, `${server!.url}/e/code.file/${encodeURIComponent(file.id)}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        await page.waitForSelector('[data-testid="page-title"]', { timeout: 60_000 });
        expect(await page.$eval('[data-testid="page-title"]', (element) => element.textContent?.trim() ?? '')).toBe(file.path?.split('/').at(-1) ?? '');
        await shotAt('file-page', 1440, 900);
      }
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await browserGoto(page, `${server!.url}/p/runs`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="runs-run"]', { timeout: 60_000 });
      await shotAt('runs', 1440, 900);
      await shotAt('runs', 390, 844);

      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await browserGoto(page, `${server!.url}/p/problems`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="problems-page"]', { timeout: 60_000 });
      await page.waitForSelector('[data-testid="problem-category"]', { timeout: 60_000 });
      const sidebarCount = Number(await page.$eval('[data-testid="nav-problems-count"]', (element) => element.textContent ?? '').catch(() => '0'));
      const total = await page.$eval('[data-testid="problems-total"]', (element) => element.textContent ?? '');
      expect(sidebarCount).toBe(Number(/\d+/u.exec(total)?.[0] ?? '0'));
      await page.screenshot({ path: join(SHOTS, 'problems-ru.png') });
      await browserGoto(page, `${server!.url}/p/sources`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="sources-page"]', { timeout: 60_000 });
      await page.screenshot({ path: join(SHOTS, 'sources-ru.png') });
      await browserGoto(page, `${server!.url}/p/settings`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="settings-page"]', { timeout: 60_000 });
      await page.screenshot({ path: join(SHOTS, 'settings-ru.png') });
      // The top bar's search stays on a page and opens the search page with the text in its address; the home keeps no
      // second search section of its own.
      await browserGoto(page, `${server!.url}/p/catalogue`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="top-search"]', { timeout: 60_000 });
      await page.click('[data-testid="top-search"]');
      await page.keyboard.type('relay');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.location.pathname === '/p/search', { timeout: 30_000 });
      await page.waitForSelector('[data-testid="search-page-results"]', { timeout: 30_000 });
      expect(new URL(page.url()).searchParams.get('text')).toBe('relay');
      expect(await page.$('[data-testid="page-search"]')).toBeNull();
      expect(await page.$('[data-testid="top-search"]')).not.toBeNull();
      expect(await page.$('[data-testid="fill-entry"]')).not.toBeNull();
      expect(failures.filter((one) => !one.includes('favicon')).join('\n')).toBe('');
    } finally {
      await page.close();
    }
  }, 900_000);

  test('the fill step panel follows a confirmed plan and fits both themes without a glossary', async () => {
    const page = await browser!.newPage();
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(String(error)));
    try {
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await browserGoto(page, `${server!.url}/p/prepare?kinds=code.file&pluginsOnly=1`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await settleRole(page);
      await page.waitForSelector('[data-testid="fill-steps"] [data-step-key]', { timeout: 30_000 });
      const press = async () => {
        const selector = '[data-testid="prepare-run"]:enabled';
        await page.waitForSelector(selector, { timeout: 30_000 }).catch(async error => {
          const reason = await page.$eval('[data-testid="prepare-run"]', button =>
            (button.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent).filter(Boolean).join(' '));
          throw new Error(`The prepared plan cannot start: ${reason}`, { cause: error });
        });
        const keys = await page.$$eval('[data-step-key]', rows => rows.map(row => row.getAttribute('data-step-key')));
        const [start] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === '/api/fill-runs' &&
            response.request().method() === 'POST', { timeout: 60_000 }),
          page.locator(selector).setTimeout(60_000).click(),
        ]);
        return { keys, status: start.status() };
      };
      let confirmed = await press();
      if (confirmed.status === 409) {
        await page.waitForSelector('[data-testid="prepare-plan-changed"]', { timeout: 30_000 });
        confirmed = await press();
      }
      expect(confirmed.status).toBe(202);
      await page.waitForFunction(() => location.pathname === '/p/run', { timeout: 60_000 });
      await page.waitForFunction(() => {
        const phase = document.querySelector('[data-testid="fill-run-page"]')?.getAttribute('data-phase');
        return phase !== undefined && phase !== null && !['queued', 'running', 'paused'].includes(phase);
      }, { timeout: 180_000 });
      expect(['succeeded', 'partial']).toContain(await page.$eval('[data-testid="fill-run-page"]', node => node.getAttribute('data-phase') ?? ''));
      await page.waitForSelector('[data-testid="fill-run-plan"] [data-step-key]', { timeout: 30_000 });
      const runSteps = await page.$$eval('[data-step-key]', rows => rows.map(row => row.getAttribute('data-step-key')));
      expect(runSteps.slice(0, confirmed.keys.length)).toEqual(confirmed.keys);
      for (const width of [1440, 390]) {
        await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
        for (const scheme of ['light', 'dark']) {
          await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
          const overflow = await page.evaluate(() => {
            const main = document.querySelector('[data-testid="shell-content"]')!;
            const plan = document.querySelector('[data-testid="fill-run-plan"]')!;
            return [document.documentElement, main, plan].map(node => node.scrollWidth - node.clientWidth);
          });
          expect(overflow).toEqual([0, 0, 0]);
          await page.focus('[data-testid="fill-run-logs-link"]');
          await page.keyboard.press('Tab');
          expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('fill-run-trace-link');
          const summary = await page.$('[data-testid="fill-step-changes"] > summary');
          if (summary !== null) {
            await summary.focus();
            await page.keyboard.press('Enter');
            expect(await summary.evaluate(node => (node.parentElement as HTMLDetailsElement).open)).toBe(true);
            await page.keyboard.press('Tab');
            expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="fill-step-changes"]')))).toBe(true);
            await summary.focus();
            await page.keyboard.press('Space');
            expect(await summary.evaluate(node => (node.parentElement as HTMLDetailsElement).open)).toBe(false);
          }
        }
      }
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      const glossary = join(root, 'agent-products', 'agent-plan', 'madarch', 'kinds', 'requirements', 'statement', 'doc.term.yaml');
      expect(existsSync(glossary)).toBe(true);
      await browserGoto(page, `${planServer!.url}/p/prepare?kinds=code.directory&pluginsOnly=1`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await settleRole(page);
      await page.waitForSelector('[data-testid="fill-steps"] [data-step-key]', { timeout: 30_000 });
      const directorySteps = await page.$$eval('[data-step-key]', rows => rows.map(row => row.getAttribute('data-step-key')));
      expect(directorySteps).not.toEqual(confirmed.keys);
      expect(failures).toEqual([]);
    } finally {
      await page.close();
    }
  }, 300_000);

  test('the agent plan and a kind page open the same preparation panel', async () => {
    const page = await browser!.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => { failures.push(String(error)); });
    page.on('console', (message) => { if (message.type() === 'error') failures.push(message.text()); });
    const shotAt = async (name: string, width: number, height: number): Promise<void> => {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.screenshot({ path: join(SHOTS, `${name}-${String(width)}.png`) });
    };
    try {
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.evaluateOnNewDocument(() => { try { window.localStorage.setItem('madarch-wiki-language', 'ru'); } catch { /* no storage */ } });
      await browserGoto(page, `${planServer!.url}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await settleRole(page);
      await page.waitForSelector('[data-testid="first-run"]', { timeout: 60_000 });
      expect(await page.$eval('[data-testid="page-title"]', (element) => element.textContent?.trim() ?? '')).toBe('agent-plan');
      expect(await page.$('[data-testid="page-search"]')).toBeNull();
      // The first-run guide states what madarch is and the three steps, and the preparation wizard stands inline.
      expect(await textOf(page)).toContain('вики этого продукта');
      expect(await textOf(page)).toContain('Проверьте набор видов');
      await page.waitForSelector('[data-testid="prepare-panel"]', { timeout: 60_000 });
      await page.waitForSelector('[data-testid="prepare-run"]', { timeout: 60_000 });
      await shotAt('first-run', 1440, 900);
      await shotAt('first-run', 390, 844);
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await browserGoto(page, `${planServer!.url}/p/catalogue?select=1`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="catalogue-kind-check-code.file"]', { timeout: 60_000 });
      await page.$eval('[data-testid="catalogue-kind-check-code.file"]', (element) => (element as HTMLInputElement).click());
      await page.waitForFunction(() => (document.querySelector('[data-testid="catalogue-selected-count"]')?.textContent ?? '').includes('Выбран 1 вид'), { timeout: 30_000 });
      await page.click('[data-testid="catalogue-show-selected"]');
      await new Promise((resolve) => setTimeout(resolve, 300));
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      await shotAt('catalogue-select-agent', 1440, 900);
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      await shotAt('catalogue-select-agent', 390, 844);
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="catalogue-prepare"]');
      await page.waitForSelector('[data-testid="prepare-plugins-only"]', { timeout: 60_000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="prepare-plugins-only"]')?.getAttribute('aria-checked') === 'true', { timeout: 60_000 });
      const planText = await textOf(page);
      expect(planText).toContain('Агент заполнит');
      expect(planText).toContain('Только плагины');
      expect(planText).toContain('Машины состояний');
      expect(planText).not.toContain('state_machines');
      expect(await page.$('[data-testid="prepare-unfilled"]')).not.toBeNull();
      expect((await page.$eval('[data-testid="prepare-run"]', (element) => (element as HTMLButtonElement).disabled))).toBe(false);
      await page.evaluate(() => { const column = document.querySelector('[data-testid="shell-content"]'); if (column !== null) column.scrollTop = 0; });
      await shotAt('prepare-top', 1440, 900);
      await shotAt('prepare-top', 390, 844);
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.evaluate(() => { document.querySelector('[data-testid="prepare-unfilled"]')?.scrollIntoView({ block: 'center' }); });
      await shotAt('prepare-no-agent', 1440, 900);
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await page.evaluate(() => { document.querySelector('[data-testid="prepare-unfilled"]')?.scrollIntoView({ block: 'center' }); });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.screenshot({ path: join(SHOTS, 'prepare-no-agent-390.png') });
      // Every installed agent stands beside «Только плагины»; a machine with one that can run shows its cap in one click.
      const usable = await page.$('[data-testid="prepare-who"] [data-available="true"]');
      if (usable !== null) {
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        const radio = await usable.$('[role="radio"]');
        await radio?.click();
        // The preparation page states the product's own pause instead of a per-run cap (owner's decision, 2026-11-30):
        // either the pause is off or it names the spend the fill will pause after.
        await page.waitForSelector('[data-testid="prepare-pause-note"]', { timeout: 60_000 });
        expect(await textOf(page)).toContain('паузу');
        await page.evaluate(() => { document.querySelector('[data-testid="prepare-who"]')?.scrollIntoView({ block: 'center' }); });
        await shotAt('prepare-agent', 1440, 900);
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
        await page.evaluate(() => { document.querySelector('[data-testid="prepare-pause-note"]')?.scrollIntoView({ block: 'center' }); });
        await new Promise((resolve) => setTimeout(resolve, 250));
        await page.screenshot({ path: join(SHOTS, 'prepare-agent-390.png') });
      }
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="prepare-change"]');
      await page.waitForSelector('[data-testid="catalogue-bottom"]', { timeout: 30_000 });
      expect(await page.$eval('[data-testid="catalogue-kind-check-code.file"]', (element) => (element as HTMLInputElement).checked)).toBe(true);
      const found = await (await browserFetch(`${planServer!.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ catalogueEntity(name: "code.file") { id } }' }) })).json() as { data?: { catalogueEntity?: { id?: string } } };
      const id = found.data?.catalogueEntity?.id;
      expect(id).toBeString();
      await browserGoto(page, `${planServer!.url}/e/catalogue/${encodeURIComponent(id!)}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="fill-kind"]', { timeout: 60_000 });
      await shotAt('kind-fill', 1440, 900);
      await shotAt('kind-fill', 390, 844);
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="fill-kind"]');
      await page.waitForSelector('[data-testid="prepare-panel"]', { timeout: 60_000 });
      await page.waitForSelector('[data-testid="prepare-plugins-only"]', { timeout: 60_000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="prepare-plugins-only"]')?.getAttribute('aria-checked') === 'true', { timeout: 60_000 });
      expect(await page.$('[data-testid="prepare-unfilled"]')).not.toBeNull();
      expect((await page.$eval('[data-testid="prepare-run"]', (element) => (element as HTMLButtonElement).disabled))).toBe(false);
      expect(failures.filter((one) => !one.includes('favicon')).join('\n')).toBe('');
    } finally {
      await page.close();
    }
  }, 600_000);

  test('a product created from scratch fills from the wiki without an agent', async () => {
    const page = await browser!.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => { failures.push(String(error)); });
    page.on('console', (message) => { if (message.type() === 'error') failures.push(message.text()); });
    const shotAt = async (name: string, width: number, height: number): Promise<void> => {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.screenshot({ path: join(SHOTS, `${name}-${String(width)}.png`) });
    };
    try {
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.evaluateOnNewDocument(() => { try { window.localStorage.setItem('madarch-wiki-language', 'ru'); } catch { /* no storage */ } });
      // The catalogue's selection mode stands at its own address.
      await browserGoto(page, `${emptyServer!.url}/p/catalogue?select=1`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await settleRole(page);
      await page.waitForSelector('[data-testid="catalogue-bottom"]', { timeout: 30_000 });
      expect(new URL(page.url()).searchParams.get('select')).toBe('1');
      // The owner's first page: the top bar's «Заполнить…» opens the catalogue's selection mode.
      await browserGoto(page, `${emptyServer!.url}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="fill-entry"]', { timeout: 60_000 });
      await shotAt('empty-home', 1440, 900);
      await page.click('[data-testid="fill-entry"]');
      await page.waitForSelector('[data-testid="catalogue-bottom"]', { timeout: 30_000 });
      expect(new URL(page.url()).pathname).toBe('/p/catalogue');
      expect(new URL(page.url()).searchParams.get('select')).toBe('1');
      await page.waitForSelector('[data-testid="catalogue-kind-check-code.file"]', { timeout: 60_000 });
      await page.$eval('[data-testid="catalogue-kind-check-code.file"]', (element) => (element as HTMLInputElement).click());
      await page.waitForFunction(() => (document.querySelector('[data-testid="catalogue-selected-count"]')?.textContent ?? '').includes('Выбран 1 вид'), { timeout: 30_000 });
      await page.click('[data-testid="catalogue-show-selected"]');
      await new Promise((resolve) => setTimeout(resolve, 300));
      await shotAt('empty-catalogue', 1440, 900);
      await shotAt('empty-catalogue', 390, 844);

      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="catalogue-prepare"]');
      await page.waitForSelector('[data-testid="prepare-panel"]', { timeout: 60_000 });
      await page.waitForSelector('[data-testid="prepare-plugins-only"]', { timeout: 60_000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="prepare-plugins-only"]')?.getAttribute('aria-checked') === 'true', { timeout: 60_000 });
      expect(await textOf(page)).toContain('Только плагины');
      expect(await textOf(page)).toContain('Машины состояний');
      expect(await textOf(page)).not.toContain('state_machines');
      expect(await page.$('[data-testid="prepare-unfilled"]')).not.toBeNull();
      await shotAt('empty-prepare', 1440, 900);
      await shotAt('empty-prepare', 390, 844);
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.evaluate(() => { document.querySelector('[data-testid="prepare-unfilled"]')?.scrollIntoView({ block: 'center' }); });
      await shotAt('empty-prepare-controls', 1440, 900);
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await page.evaluate(() => { document.querySelector('[data-testid="prepare-unfilled"]')?.scrollIntoView({ block: 'center' }); });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.screenshot({ path: join(SHOTS, 'empty-prepare-controls-390.png') });

      // The plugins-only press: the agent's fields stay unfilled, and the fill runs to its end.
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.click('[data-testid="prepare-run"]');
      await page.waitForFunction(() => window.location.pathname === '/p/run', { timeout: 60_000 });
      await page.waitForSelector('[data-testid="fill-run-page"]', { timeout: 60_000 });
      await page.waitForFunction(() => ['running', 'created', 'planning'].includes(document.querySelector('[data-testid="fill-run-page"]')?.getAttribute('data-state') ?? ''), { timeout: 60_000 });
      const firstState = await page.$eval('[data-testid="fill-run-page"]', (element) => element.getAttribute('data-state'));
      process.stdout.write(`EMPTY RUN FIRST STATE ${String(firstState)}\n`);
      const paused = await page.waitForFunction(() => {
        const state = document.querySelector('[data-testid="fill-run-page"]')?.getAttribute('data-state') ?? '';
        return state === 'running' || ['succeeded', 'completed_partial', 'failed', 'cancelled', 'blocked'].includes(state);
      }, { timeout: 60_000 }).then(() => true, () => false);
      expect(paused).toBe(true);
      await shotAt('empty-run', 1440, 900);
      await page.waitForFunction(() => {
        const state = document.querySelector('[data-testid="fill-run-page"]')?.getAttribute('data-state') ?? '';
        return state !== '' && !['created', 'planning', 'running', 'pausing', 'cancelling'].includes(state);
      }, { timeout: 600_000 });
      const end = await textOf(page);
      expect(end).not.toContain('/work/');
      expect(end).not.toMatch(/\b[0-9a-f]{40}\b/u);
      const state = await page.$eval('[data-testid="fill-run-page"]', (element) => element.getAttribute('data-state'));
      expect(['succeeded', 'completed_partial']).toContain(state ?? '');
      await page.waitForSelector('[data-testid="fill-entry"]', { timeout: 30_000 });
      await page.screenshot({ path: join(SHOTS, 'empty-end-1440.png') });
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.screenshot({ path: join(SHOTS, 'empty-end-390.png') });
      expect(failures.filter((one) => !one.includes('favicon')).join('\n')).toBe('');
    } finally {
      await page.close();
    }
  }, 900_000);
});
