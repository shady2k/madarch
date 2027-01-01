import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { archifyPreviewOperation } from "../../test-support/archify-preview-operation.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { buildErdDocument } from "../../plugins/renderer/archify/src/document.ts";
import { PG_URL } from "./pg-helpers.ts";

const createDiagram = defineEntityTestOperation("diagram.create", graphRow);

const VIEWPORTS = [
  [1440, 900],
  [390, 844],
] as const;

async function checkPreview(server: Awaited<ReturnType<typeof startBrowserServer>>): Promise<void> {
  const source = JSON.stringify(
    buildErdDocument(
      {
        title: "Заказы",
        entities: ["orders", "customers"].map((id) => ({
          id,
          label: id,
          attributes: [{ name: "id", type: "bigint" }],
        })),
        relationships: [
          { from: "orders", to: "customers", label: "fk", fromCardinality: "many", toCardinality: "one" },
        ],
      },
      "ru",
    ),
  );
  const call = browserWorkspaceCalls(server);
  const preview = await call(archifyPreviewOperation, { source });
  assert.match(preview.html, /<svg[\s>]/);
  await call(createDiagram, {
    requestId: "r-archify",
    id: "dgm-archify",
    title: "Заказы",
    format: "archify",
    content: source,
  });
  const css = await fetch(`${server.url}/web.css`);
  assert.match(css.headers.get("content-type") ?? "", /^text\/css/);
}

async function checkMermaidSchema(page: Awaited<ReturnType<typeof launchCdpPage>>): Promise<void> {
  const selector = `[...${SCHEMA}.querySelectorAll('[data-testid="diagram-engine-switch"] button')].find(button => button.textContent.trim() === 'Mermaid')`;
  await page.setViewport(1440, 900);
  await page.waitFor(selector);
  await page.evalJs(`${selector}.click()`);
  for (const [width, height] of VIEWPORTS) {
    await page.setViewport(width, height);
    const trigger = `${SCHEMA}.querySelector('[data-testid="diagram-fullscreen-trigger"]')`;
    await page.waitFor(trigger);
    await page.evalJs(`${trigger}.click()`);
    const dialog = `document.querySelector('[role="dialog"]')`;
    await page.waitFor(`${dialog}?.querySelector('.diagram-mermaid-browser svg')`);
    const box = `${dialog}.querySelector('.dg-zoom-box')`;
    await page.evalJs(`${dialog}.querySelector('button[aria-label="Исходный размер"]').click()`);
    await checkFullscreenGestures(page, dialog, ".dg-zoom-box");
    if (width < 500) {
      await page.spreadTouches(width / 2, height / 2);
      await page.waitFor(`${box}.dataset.diagramMode === 'actual'`);
      await page.evalJs(`${dialog}.querySelector('button[aria-label="Вписать"]').click()`);
    }
    await captureFullscreenThemes(page, "mermaid-schema", width);
    await page.evalJs(`${dialog}.querySelector('button[aria-label="Закрыть диаграмму"]').click()`);
    await page.waitFor(`!${dialog}`);
  }
}

async function signInRussian(page: Awaited<ReturnType<typeof launchCdpPage>>, url: string): Promise<void> {
  assert.equal(await page.evalJs<number>("1 + 1"), 2);
  await page.navigate(`${url}/health`);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  assert.equal(
    await page.evalJs<number>(
      `fetch('/api/auth/local', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}).then(r=>r.status)`,
    ),
    204,
  );
  await page.evalJs(`localStorage.setItem("madarch.language", "ru")`);
}

const SCHEMA = `document.querySelector('[data-testid="type-schema-diagram"]')`;

async function selectRepositoryArchify(page: Awaited<ReturnType<typeof launchCdpPage>>, url: string): Promise<void> {
  await page.setViewport(1440, 900);
  await page.navigate(`${url}/?ui=ru#catalog?type=repository.list`);
  const engine = `[...${SCHEMA}.querySelectorAll('[data-testid="diagram-engine-switch"] button')].find(button => button.textContent.trim() === 'Archify')`;
  await page.waitFor(SCHEMA, 30_000);
  await page.waitFor(`(() => { const button = ${engine}; if (!button) return false; button.click(); return true; })()`);
}

async function checkFullscreenLayout(
  page: Awaited<ReturnType<typeof launchCdpPage>>,
  dialog: string,
  width: number,
): Promise<void> {
  const geometry = await page.evalJs<{
    width: number;
    height: number;
    canvasHeight: number;
    viewportHeight: number;
  }>(`(() => {
      const dialog = ${dialog};
      const frame = dialog.querySelector('iframe');
      return { width: dialog.clientWidth, height: dialog.clientHeight, canvasHeight: frame.clientHeight, viewportHeight: innerHeight };
    })()`);
  assert.ok(geometry.width >= width - 1 && geometry.height >= geometry.viewportHeight - 1, JSON.stringify(geometry));
  assert.ok(geometry.canvasHeight >= geometry.viewportHeight * 0.75, JSON.stringify(geometry));
  await captureFullscreenThemes(page, "archify-repository", width);
}

async function captureFullscreenThemes(
  page: Awaited<ReturnType<typeof launchCdpPage>>,
  name: string,
  width: number,
): Promise<void> {
  for (const theme of ["light", "dark"]) {
    await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    if (process.env.MADARCH_TEST_SCREENSHOT_DIR) {
      await page.screenshot(`${process.env.MADARCH_TEST_SCREENSHOT_DIR}/${name}-full-${theme}-${String(width)}.png`);
    }
  }
}

async function checkFullscreenGestures(
  page: Awaited<ReturnType<typeof launchCdpPage>>,
  dialog: string,
  viewport = "iframe",
): Promise<void> {
  const center = await page.evalJs<{ x: number; y: number }>(`(() => {
      const rect = ${dialog}.querySelector(${JSON.stringify(viewport)}).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
  await page.wheel(center.x, center.y, 0, -35, true);
  await page.waitFor(`Number.parseInt(${dialog}.querySelector('.dg-zoom-bar output')?.textContent) > 100`);
  const pan = `${dialog}.querySelector('.dg-zoom-box').scrollLeft`;
  const left = await page.evalJs<number>(pan);
  await page.wheel(center.x, center.y, 45, 0);
  await page.waitFor(`${pan} > ${String(left)}`);
  await page.evalJs(`${dialog}.querySelector('button[aria-label="Вписать"]').click()`);
  await page.waitFor(`${dialog}.querySelector('.dg-zoom-box').dataset.diagramMode === 'fit'`);
}

async function checkRepositorySchema(page: Awaited<ReturnType<typeof launchCdpPage>>): Promise<void> {
  const rendered = `querySelector('iframe[title="Archify"]')?.srcdoc`;
  const dialog = `document.querySelector('[role="dialog"]')`;
  for (const [width, height] of VIEWPORTS) {
    await page.setViewport(width, height);
    await page.evalJs(`document.documentElement.dataset.theme = 'dark'`);
    await page.waitFor(`${SCHEMA}?.${rendered}?.includes('<svg') && ${SCHEMA}.${rendered}.includes('Репозитории')`);
    if (process.env.MADARCH_TEST_SCREENSHOT_DIR) {
      await page.evalJs(`${SCHEMA}.scrollIntoView({block: 'center'})`);
      await page.screenshot(`${process.env.MADARCH_TEST_SCREENSHOT_DIR}/archify-repository-${String(width)}.png`);
    }
    await page.evalJs(`(() => {
      window.archifyFullscreenLoaded = false;
      const onLoad = (event) => {
        if (!event.target.matches?.('[role="dialog"] iframe[title="Archify"]')) return;
        document.removeEventListener('load', onLoad, true);
        window.archifyFullscreenLoaded = true;
      };
      document.addEventListener('load', onLoad, true);
      ${SCHEMA}.querySelector('[data-testid="diagram-fullscreen-trigger"]').click();
    })()`);
    await page.waitFor(`window.archifyFullscreenLoaded && ${dialog}?.${rendered}?.includes('<svg')`);
    await checkFullscreenLayout(page, dialog, width);
    await checkFullscreenGestures(page, dialog);
    await page.evalJs(`${dialog}.querySelector('button[aria-label="Закрыть диаграмму"]').click()`);
    await page.waitFor(`!${dialog}`);
  }
}

void test(
  "Archify type schema and Mermaid type schema support fullscreen zoom and pan",
  { timeout: 110_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
        name: "Archify Preview",
        template: "product-management",
        contentLanguage: "ru",
      });
      await checkPreview(server);
      const page = await launchCdpPage();
      try {
        await signInRussian(page, server.url);
        await selectRepositoryArchify(page, server.url);
        await checkRepositorySchema(page);
        await checkMermaidSchema(page);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
