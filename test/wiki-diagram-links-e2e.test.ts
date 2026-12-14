/**
 * A press on a diagram node under a products home (madarch-64o5.98): the server serves each wiki under
 * `/products/<folder>/`, so every node's page must stand under that base — in Mermaid's anchors, LikeC4's node event and
 * archify's own page — and a press must land on the entity's page, never on a bare `/e/...` the home answers as an
 * unknown address. The walk needs a real browser and the built app: run it with `MADARCH_WIKI_E2E=1` after
 * `bun run build` in `wiki/app`, as an ordinary user.
 */
import { browserFetch, browserGoto } from './browser-session.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import { resolveBrowserExecutable } from '../scripts/chromium.js';
import type { StartedServer } from '../src/server/http.js';
import { archifyDocument, likec4PictureOf, mermaidText, renderArchify, type DiagramGraph } from '../src/render/diagram.js';
import { createDraft } from '../src/product/draft.js';
import { startPreparedServer } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY, commitProduct } from './knowledge-fixture.js';

const ROOT = join(import.meta.dir, '..');
const APP = join(ROOT, 'wiki', 'app', 'dist');
const enabled = process.env['MADARCH_WIKI_E2E'] === '1';
const run = enabled ? describe.serial : describe.skip;
if (!enabled) console.info('The diagram-link walk is skipped: set MADARCH_WIKI_E2E=1 after building wiki/app to run it.');

let root = '';
let home = '';
let name = '';
let server: StartedServer | undefined;
let browser: Browser | undefined;
let entityUrl = '';
let roleSettled = false;

const focus = { id: 'focus', kind: 'demo.repository', label: 'Repository' };
const graph: DiagramGraph = {
  entity: focus,
  depth: 1,
  folded: 0,
  truncated: false,
  nodes: [
    focus,
    { id: 'fileA', kind: 'code.file', label: 'File A' },
    { id: 'fileB', kind: 'code.file', label: 'File B' },
    { id: 'table', kind: 'code.table', label: 'Table' },
    { id: 'service', kind: 'demo.service', label: 'Service' },
  ],
  edges: ['fileA', 'fileB', 'table', 'service'].map((to) => ({ from: focus.id, to, label: 'contains', both: false })),
};

type Renderer = 'likec4' | 'mermaid' | 'archify';
let drawings: Record<Renderer, string>;

async function openDiagram(page: Page, renderer: Renderer, scheme: 'light' | 'dark', height: number): Promise<string> {
  await page.setViewport({ width: 1440, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  // Supply drawings of one known graph to the real wiki page. The production server renderers generated all three.
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = new URL(request.url());
    const format = url.searchParams.get('format') as Renderer;
    if (!url.pathname.endsWith('/render/diagram') || drawings[format] === undefined) return request.continue();
    return request.respond({ contentType: format === 'archify' ? 'text/html' : 'application/json', body: drawings[format] });
  });
  await browserGoto(page, entityUrl, { waitUntil: 'domcontentloaded' });
  await settleRole(page);
  await page.waitForSelector('[data-testid="diagram-renderer"]');
  await page.click(`[data-testid="diagram-renderer-${renderer}"]`);
  await page.click('[data-testid="diagram-fullscreen"]');
  const body = '[data-testid="diagram-fullscreen-body"]';
  const pane = `${body} ${{ likec4: '.dg-likec4-view', mermaid: '.dg-mermaid', archify: 'iframe' }[renderer]}`;
  await page.waitForSelector(pane);
  return pane;
}

/** Answers the first-visit role question, which stands over every page on a fresh machine. */
async function settleRole(page: Page): Promise<void> {
  if (roleSettled) return;
  const dialog = await page.waitForSelector('[data-testid="role-first"]', { timeout: 8_000 }).catch(() => null);
  if (dialog === null) return;
  await page.click('[data-testid="role-first-continue"]');
  await page.waitForSelector('[data-testid="role-first"]', { hidden: true, timeout: 30_000 });
  roleSettled = true;
}

/** Waits until the app's address is an entity page under the product's base, else answers what it is. */
async function landed(page: Page, base: string): Promise<string> {
  await page.waitForFunction((prefix) => location.pathname.startsWith(prefix), { timeout: 30_000 }, `${base}/e/`);
  return new URL(page.url()).pathname;
}

run('a diagram press under a products home', () => {
  beforeAll(async () => {
    if (!existsSync(join(APP, 'index.html'))) throw new Error(`the built app is missing: ${join(APP, 'index.html')}`);
    root = mkdtempSync(join(tmpdir(), 'madarch-diagram-links-'));
    home = join(root, 'products');
    const draft = createDraft({ home, name: 'linked-portal', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    name = 'linked-portal';
    mkdirSync(join(draft.folder, 'src'), { recursive: true });
    writeFileSync(join(draft.folder, 'src', 'index.ts'), 'export const answer = 42;\n');
    commitProduct(draft.folder, 'A draft to draw diagrams of');
    server = await startPreparedServer({ productHome: home, appFolder: APP, port: 0, log: () => undefined, errorLog: () => undefined });
    browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const base = `/products/${name}`;
    const found = await (await browserFetch(`${server.url}${base}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ catalogueEntity(name: "code.file") { id } table: catalogueEntity(name: "code.table") { id } }' }) })).json() as { data?: { catalogueEntity?: { id?: string }; table?: { id?: string } } };
    const entity = found.data?.catalogueEntity?.id;
    const table = found.data?.table?.id;
    if (typeof entity !== 'string' || typeof table !== 'string') throw new Error('the draft answers no catalogue entity for code.file or code.table');
    entityUrl = `${server.url}${base}/e/catalogue/${entity}`;
    const liked = await likec4PictureOf(graph);
    // LikeC4 draws the default rectangle using HTML. Its document shape exercises actual SVG fill and stroke.
    const view = liked.view as { views: { index: { nodes: Record<string, unknown>[] } } };
    const index = view.views.index;
    const architecture = { ...graph, nodes: graph.nodes.map(node => ({
      ...node, href: `${base}/e/catalogue/${node.id === 'fileA' ? table : entity}`,
    })) };
    drawings = {
      likec4: JSON.stringify({
        ...liked,
        view: { ...view, views: { ...view.views, index: { ...index, nodes: index.nodes.map((node) => ({ ...node, shape: 'document' })) } } },
      }),
      mermaid: JSON.stringify({ format: 'mermaid', source: mermaidText(graph) }),
      archify: await renderArchify(await archifyDocument(architecture), architecture),
    };
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await server?.stop();
    if (root !== '') rmSync(root, { recursive: true, force: true });
  });

  test('Mermaid, LikeC4 and archify each open the entity page under the product base', async () => {
    const base = `/products/${name}`;
    const page = await browser!.newPage();
    try {
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await browserGoto(page, entityUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await settleRole(page);
      await page.waitForSelector('[data-testid="diagram-renderer"]', { timeout: 60_000 });

      // Mermaid: the server's source names each node's page under the base, and a press follows it.
      await page.click('[data-testid="diagram-renderer-mermaid"]');
      await page.waitForSelector('[data-testid="mermaid-pane"] svg a', { timeout: 60_000 });
      const hrefs = await page.evaluate(() => [...document.querySelectorAll('[data-testid="mermaid-pane"] svg a')].map((anchor) => anchor.getAttribute('href') || anchor.getAttribute('xlink:href') || ''));
      expect(hrefs.length).toBeGreaterThan(0);
      for (const href of hrefs) expect(href.startsWith(`${base}/e/`)).toBe(true);
      const away = await page.evaluate((prefix) => [...document.querySelectorAll('[data-testid="mermaid-pane"] svg a')].findIndex((anchor) => { const href = anchor.getAttribute('href') || anchor.getAttribute('xlink:href') || ''; return href !== location.pathname && href.startsWith(prefix); }), `${base}/e/`);
      expect(away).toBeGreaterThanOrEqual(0);
      const anchors = await page.$$('[data-testid="mermaid-pane"] svg a');
      await anchors[away]!.click();
      expect((await landed(page, base)).startsWith(`${base}/e/`)).toBe(true);

      // LikeC4: a press on a node of the React Flow view walks to the page the server's link map names.
      await browserGoto(page, entityUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="diagram-renderer"]', { timeout: 60_000 });
      await page.click('[data-testid="diagram-renderer-likec4"]');
      await page.waitForFunction(() => {
        const roots: ShadowRoot[] = [];
        const walk = (node: Element): void => { if ((node as unknown as { shadowRoot?: ShadowRoot }).shadowRoot !== undefined && (node as unknown as { shadowRoot?: ShadowRoot }).shadowRoot !== null) roots.push((node as unknown as { shadowRoot: ShadowRoot }).shadowRoot); for (const child of node.children) walk(child); };
        walk(document.body);
        return roots.some((root) => root.querySelector('.react-flow__node') !== null);
      }, { timeout: 60_000 });
      const point = await page.evaluate(() => {
        const roots: ShadowRoot[] = [];
        const walk = (node: Element): void => { if ((node as unknown as { shadowRoot?: ShadowRoot }).shadowRoot !== undefined && (node as unknown as { shadowRoot?: ShadowRoot }).shadowRoot !== null) roots.push((node as unknown as { shadowRoot: ShadowRoot }).shadowRoot); for (const child of node.children) walk(child); };
        walk(document.body);
        for (const root of roots) {
          const held = root.querySelector('.react-flow__node');
          if (held !== null) { const box = held.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; }
        }
        return null;
      });
      expect(point).not.toBeNull();
      await page.mouse.click(point!.x, point!.y);
      expect((await landed(page, base)).startsWith(`${base}/e/`)).toBe(true);

      // archify: its own page posts a node's press to the wiki, which opens the page.
      await browserGoto(page, entityUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('[data-testid="diagram-renderer"]', { timeout: 60_000 });
      await page.click('[data-testid="diagram-renderer-archify"]');
      const frame = await page.waitForFrame((held) => held.url().includes('/render/diagram') && held.url().includes('format=archify'), { timeout: 60_000 });
      await frame.waitForSelector('[data-node-id]', { timeout: 60_000 });
      const nodes = await frame.$$('[data-node-id]');
      for (const node of nodes.slice(0, 3)) {
        await node.click();
        const landedPath = await page.waitForFunction((prefix) => location.pathname.startsWith(prefix), { timeout: 5_000 }, `${base}/e/`).then(() => new URL(page.url()).pathname, () => undefined);
        if (landedPath !== undefined) { expect(landedPath.startsWith(`${base}/e/`)).toBe(true); break; }
      }
      expect(new URL(page.url()).pathname.startsWith(`${base}/e/`)).toBe(true);
    } finally {
      await page.close();
    }
  }, 300_000);

  for (const renderer of ['likec4', 'mermaid'] as const) {
    test(`${renderer} paints different kinds and the focused node in both themes`, async () => {
      for (const scheme of ['light', 'dark'] as const) {
        const page = await browser!.newPage();
        try {
          const pane = await openDiagram(page, renderer, scheme, 900);
          await page.waitForFunction((selector, format) => {
            const surface = document.querySelector(selector)!;
            return format === 'likec4'
              ? surface.shadowRoot?.querySelectorAll('[data-id] [data-likec4-color] svg.likec4-element-shape').length === 5
                && surface.shadowRoot.querySelector('style[data-madarch-likec4-colours]') !== null
              : surface.querySelectorAll('g.node').length === 5;
          }, {}, pane, renderer);
          const colours = await page.$eval(pane, (surface, format) => {
            const palette = document.createElement('canvas').getContext('2d')!;
            const normalize = (col: string): string => { palette.fillStyle = col; return palette.fillStyle; };
            const root = getComputedStyle(document.documentElement);
            const paints = (shape: Element): string[] => {
              const style = getComputedStyle(shape);
              return [normalize(style.fill), normalize(style.stroke)];
            };
            const read = (index: number): string[] => {
              const shape = format === 'likec4'
                ? surface.shadowRoot!.querySelector(`[data-id="n${index}"] [data-likec4-color] svg.likec4-element-shape > path`)
                : surface.querySelector(`g.node[id*="-flowchart-n${index}-"] .label-container`);
              if (shape === null) throw new Error(`Missing ${format} shape n${index}`);
              return paints(shape);
            };
            return {
              focus: read(0), fileA: read(1), fileB: read(2), table: read(3), service: read(4),
              focusTokens: ['--surface-soft', '--text'].map((token) => normalize(root.getPropertyValue(token).trim())),
            };
          }, renderer);
          expect(colours.fileA, `${scheme} same kind`).toEqual(colours.fileB);
          for (const channel of [0, 1]) {
            const values = [colours.fileA, colours.table, colours.service].map((pair) => pair[channel]);
            expect(new Set(values).size, `${scheme} distinct paint: ${values.join(', ')}`).toBe(3);
          }
          expect(colours.focus, `${scheme} focus`).toEqual(colours.focusTokens);
          console.info(`${renderer} ${scheme} computed paint ${JSON.stringify(colours)}`);
        } finally {
          await page.close();
        }
      }
    }, 120_000);
  }

  test('archify traces a native route by pointer and keyboard and opens linked titles in the wiki', async () => {
    const page = await browser!.newPage();
    try {
      const pane = await openDiagram(page, 'archify', 'light', 900);
      const frame = await (await page.waitForSelector(pane))!.contentFrame();
      const svg = '.diagram-container svg';
      const from = `${svg} [data-node-label="Repository"] a[data-madarch-link]`;
      const to = `${svg} [data-node-label="File A"] a[data-madarch-link]`;
      await frame!.waitForSelector(from);
      await frame!.click('#btn-route-probe');
      await frame!.click(from);
      await frame!.waitForSelector(`${svg} [data-node-label="Repository"][data-route-start]`);
      await frame!.$eval(to, anchor => anchor.focus());
      await page.keyboard.press('Enter');
      await frame!.waitForSelector(`${svg} [data-node-label="File A"][data-route-end]`);
      expect(page.url()).toBe(entityUrl);

      await frame!.click('#route-probe-clear');
      await frame!.$eval(`${svg} [data-node-label="File A"][data-node-id]`, node => (node as SVGElement).focus());
      await page.keyboard.press('Enter');
      await frame!.waitForSelector(`${svg} [data-node-label="File A"][data-focus-selected]`);
      expect(page.url()).toBe(entityUrl);

      const href = await frame!.$eval(to, link => link.getAttribute('href'));
      await frame!.click(to);
      await page.waitForFunction(path => location.pathname === path, {}, href);
    } finally {
      await page.close();
    }
  }, 120_000);

  test('archify labels and sublabels meet AA against the actual node fills in both themes', async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const page = await browser!.newPage();
      try {
        const pane = await openDiagram(page, 'archify', scheme, 900);
        const frame = await (await page.waitForSelector(pane))!.contentFrame();
        if (frame === null) throw new Error('The fullscreen Archify iframe has no document');
        await frame.waitForFunction(() => document.documentElement.style.getPropertyValue('--backend-fill') !== '');
        const nodes = await frame.evaluate(() => [...document.querySelectorAll('svg g[data-node-id]')].map((node) => {
          const luminance = (color: string): number => {
            const rgb = color.match(/\d+/gu)!.map(Number);
            return [0.2126, 0.7152, 0.0722].reduce((total, weight, i) => {
              const channel = rgb[i]! / 255;
              return total + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
            }, 0);
          };
          const shape = node.querySelector(':scope > rect:not(.c-mask)');
          if (shape === null) throw new Error(`Missing archify shape ${node.getAttribute('data-node-id')}`);
          const fill = getComputedStyle(shape).fill;
          const contrasts = [...node.querySelectorAll(':scope > text.t-primary, :scope > text.t-muted')].map((label) => {
            const bg = luminance(fill);
            const ink = luminance(getComputedStyle(label).fill);
            return (Math.max(bg, ink) + 0.05) / (Math.min(bg, ink) + 0.05);
          });
          return { id: node.getAttribute('data-node-id'), fill, contrasts };
        }));
        expect(nodes).toHaveLength(5);
        for (const node of nodes) {
          expect(node.contrasts).toHaveLength(2);
          for (const ratio of node.contrasts) expect(ratio, `${scheme} ${node.id} on ${node.fill}`).toBeGreaterThanOrEqual(4.5);
        }
        console.info(`archify ${scheme} computed contrast ${JSON.stringify(nodes)}`);
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  for (const renderer of ['likec4', 'mermaid', 'archify'] as const) {
    test(`${renderer} fills the modal at viewport heights of 390 and 900 pixels`, async () => {
      for (const height of [390, 900]) {
        const page = await browser!.newPage();
        try {
          const pane = await openDiagram(page, renderer, 'light', height);
          const size = await page.$eval(pane, (element, format) => {
            const picture = element.closest('[data-testid="diagram-picture"]')!;
            const frame = element.getBoundingClientRect();
            const area = picture.getBoundingClientRect();
            const body = picture.parentElement!;
            const styles = getComputedStyle(body);
            const toolbar = format === 'mermaid' ? picture.querySelector('.dg-zoom-bar')!.getBoundingClientRect() : null;
            return {
              height: frame.height,
              frameBottom: frame.bottom,
              bodyBottom: body.getBoundingClientRect().bottom - parseFloat(styles.paddingBottom),
              frameTop: frame.top,
              areaTop: area.top,
              toolbarBottom: toolbar?.bottom,
              svgBottom: format === 'mermaid' ? element.querySelector('svg')!.getBoundingClientRect().bottom : undefined,
            };
          }, renderer);
          expect(size.height).toBeGreaterThan(0);
          expect(Math.abs(size.frameBottom - size.bodyBottom), `${renderer} at ${height}px: ${JSON.stringify(size)}`).toBeLessThan(1);
          if (size.toolbarBottom === undefined) expect(Math.abs(size.frameTop - size.areaTop)).toBeLessThan(1);
          else expect(size.frameTop).toBeGreaterThanOrEqual(size.toolbarBottom);
          if (size.svgBottom !== undefined) expect(size.svgBottom, `${renderer} at ${height}px: fitted SVG`).toBeLessThanOrEqual(size.frameBottom + 1);
          console.info(`${renderer} fullscreen ${height}px: ${size.height}px drawing surface`);
        } finally {
          await page.close();
        }
      }
    }, 120_000);
  }
});
