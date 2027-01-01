import { z } from "zod";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const VIEWPORTS = [
  [1440, 900],
  [390, 844],
] as const;

async function selectLikeC4(
  page: Awaited<ReturnType<typeof launchCdpPage>>,
  url: string,
  language: string,
  width: number,
  height: number,
): Promise<void> {
  assert.equal(await page.evalJs<number>("1 + 1"), 2);
  await page.navigate(`${url}/health`);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  assert.equal(
    await page.evalJs<number>(
      `fetch('/api/auth/local', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}).then(r=>r.status)`,
    ),
    204,
  );
  await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(language)})`);
  await page.setViewport(width, height);
  await page.navigate(`${url}/?ui=${language}#catalog?type=adr.list`);
  const section = `document.querySelector('[data-testid="type-schema-diagram"]')`;
  const engine = `[...${section}.querySelectorAll('[data-testid="diagram-engine-switch"] button')].find(button => button.textContent.trim() === 'LikeC4')`;
  await page.waitFor(section, 30_000);
  await page.evalJs(`document.documentElement.dataset.theme = 'dark'`);
  await page.waitFor(`(() => { const button = ${engine}; if (!button) return false; button.click(); return true; })()`);
}

async function checkFullscreen(
  page: Awaited<ReturnType<typeof launchCdpPage>>,
  section: string,
  width: number,
  language: string,
): Promise<void> {
  await page.evalJs(`${section}.querySelector('[data-testid="diagram-fullscreen-trigger"]').click()`);
  const dialog = `document.querySelector('[role="dialog"]')`;
  const host = `${dialog}?.querySelector('[data-native-diagram-viewport]')`;
  const viewport = `[...(${host}?.querySelectorAll('*') ?? [])].find(el => el.shadowRoot)?.shadowRoot?.querySelector('.react-flow__viewport')`;
  await page.waitFor(`${viewport}?.querySelector('.react-flow__node')`);
  const center = await page.evalJs<{ x: number; y: number }>(`(() => {
    const rect = ${host}.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  const transform = `(${viewport})?.style.transform`;
  const scale = `new DOMMatrix(${transform}).a`;
  const before = await page.evalJs<number>(scale);
  await page.wheel(center.x, center.y, 0, -420, true);
  await page.waitFor(`${scale} > ${String(before)}`);
  const zoomed = await page.evalJs<number>(scale);
  const fit = language === "ru" ? "Вписать" : "Fit";
  await page.evalJs(`${dialog}.querySelector('button[aria-label="${fit}"]').click()`);
  await page.waitFor(`${scale} < ${String(zoomed)}`);
  if (process.env.MADARCH_TEST_SCREENSHOT_DIR) {
    await page.screenshot(`${process.env.MADARCH_TEST_SCREENSHOT_DIR}/likec4-full-${language}-${String(width)}.png`);
  }
  const close = language === "ru" ? "Закрыть диаграмму" : "Close diagram";
  await page.evalJs(`${dialog}.querySelector('button[aria-label="${close}"]').click()`);
  await page.waitFor(`!${dialog}`);
}

async function checkSchema(
  page: Awaited<ReturnType<typeof launchCdpPage>>,
  url: string,
  language: string,
): Promise<void> {
  const section = `document.querySelector('[data-testid="type-schema-diagram"]')`;
  for (const [width, height] of VIEWPORTS) {
    await selectLikeC4(page, url, language, width, height);

    await page.waitFor(
      `(() => {
      const node = [...${section}.querySelectorAll('*')].find(element => element.shadowRoot)?.shadowRoot?.querySelector('.react-flow__node');
      return node && node.getBoundingClientRect().width > 0 && getComputedStyle(node).visibility === 'visible';
    })()`,
      30_000,
    );
    if (process.env.MADARCH_TEST_SCREENSHOT_DIR) {
      await page.evalJs(`${section}.scrollIntoView({block: 'center'})`);
      await page.screenshot(`${process.env.MADARCH_TEST_SCREENSHOT_DIR}/likec4-${language}-${String(width)}.png`);
    }
    await checkFullscreen(page, section, width, language);
  }
}

const likec4Preview = defineEntityTestOperation("likec4.preview", z.object({ status: z.string() }));

void test("LikeC4 preview renders an ADR diagram on the Schema tab", { timeout: 110_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
      name: "LikeC4 Preview",
      template: "product-management",
      contentLanguage: "ru",
    });
    const invalid = await browserWorkspaceCalls(server)(likec4Preview, { source: "" });
    assert.equal(invalid.status, "error");
    const page = await launchCdpPage();
    try {
      for (const language of ["ru", "en"]) {
        await checkSchema(page, server.url, language);
      }
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
