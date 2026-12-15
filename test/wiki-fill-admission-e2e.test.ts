import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { resolveBrowserExecutable } from '../scripts/chromium.js';
import { browserGoto } from './browser-session.js';
import { exerciseFillAdmission } from './fill-admission-fixture.js';

test.skipIf(process.env['MADARCH_WIKI_E2E'] !== '1')('the wiki refreshes a refused plan and shows a claimed run stopping before execution', async () => {
  const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const shots = process.env['MADARCH_WIKI_SHOTS'] ?? '/work/shots';
  mkdirSync(shots, { recursive: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const posts: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(String(error)));
    const ready = '[data-testid="prepare-run"]:enabled';
    const resolveRole = async () => {
      const role = '[data-testid="role-first"]';
      if (await page.$(role) === null) return;
      await page.locator('[data-testid="role-first-continue"]').click();
      await page.waitForSelector(role, { hidden: true });
    };
    const isPost = (request: { url(): string; method(): string }, path: string) =>
      request.method() === 'POST' && new URL(request.url()).pathname.endsWith(path);
    await exerciseFillAdmission('drift', {
      appFolder: join(import.meta.dir, '../wiki/app/dist'),
      async confirm({ url, changeCondition, queued }) {
        await browserGoto(page, `${url}/p/prepare?kinds=code.directory&pluginsOnly=1`);
        await page.waitForSelector(ready);
        await resolveRole();
        await page.setRequestInterception(true);
        const changed = Promise.withResolvers<void>();
        page.on('request', request => {
          if (!isPost(request, '/api/fill-runs')) { void request.continue(); return; }
          posts.push(request.postData() ?? '');
          if (posts.length !== 1) { void request.continue(); return; }
          void changeCondition().then(async () => { await request.continue(); changed.resolve(); },
            error => { void request.abort(); changed.reject(error); });
        });
        const start = () => page.waitForResponse(response => isPost(response.request(), '/api/fill-runs'));
        const press = () => page.locator(ready).click();
        const [refused] = await Promise.all([start(), press(), changed.promise]).catch(async error => {
          const detail = await page.$eval('[data-testid="prepare-panel"]', node => node.textContent).catch(() => null);
          throw new Error(`The first confirmation did not reach the server (${posts.length} POSTs): ${detail}`, { cause: error });
        });
        expect(refused.status()).toBe(409);
        const body = await refused.json();
        expect(body).toEqual({ error: expect.objectContaining({ code: 'FILL_PLAN_CHANGED' }) });
        expect(await queued()).toEqual([]);
        await page.waitForSelector('[data-testid="prepare-plan-changed"]');
        await page.waitForSelector(ready);
        expect(posts).toHaveLength(1);
        expect(new URL(page.url()).pathname).toBe('/p/prepare');
        await resolveRole();
        await page.$eval('[data-testid="prepare-plan-changed"]', notice => notice.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: join(shots, 'admission-refreshed.png') });
        const [accepted] = await Promise.all([start(), press()]);
        expect(accepted.status()).toBe(202);
        expect(posts).toHaveLength(2);
        const [stale, fresh] = posts.map(post => JSON.parse(post));
        expect(fresh.planDigest).not.toBe(stale.planDigest);
        const acceptedBody = await accepted.json();
        expect(acceptedBody.plan.planDigest).toBe(fresh.planDigest);
        console.info('Admission: HTTP 409 FILL_PLAN_CHANGED, zero queued jobs. Explicit fresh confirmation: HTTP 202.');
        return Response.json(acceptedBody, { status: accepted.status() });
      },
      async observeRun(url, runId) {
        await page.waitForFunction(() => location.pathname === '/p/run');
        await page.waitForFunction(() => document.body.textContent?.includes('Prepare a new plan'), { timeout: 60_000 });
        await resolveRole();
        const report = await page.$eval('[data-testid="fill-run-page"]', element => element.textContent);
        expect(report).toContain('selected producer disk has no enabled lock');
        expect(page.url()).toContain(url);
        expect(page.url()).toContain(runId);
        expect(pageErrors).toEqual([]);
        await page.screenshot({ path: join(shots, 'admission-stopped.png') });
        console.info(`Admission: ${runId} stopped before any step: selected producer disk has no enabled lock.`);
      },
    });
  } finally {
    await browser.close();
  }
}, 180_000);
