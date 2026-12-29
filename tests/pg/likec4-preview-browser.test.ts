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
  }
}

void test("LikeC4 preview renders an ADR diagram on the Schema tab", { timeout: 110_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await server.invoke("workspace.create", {
      name: "LikeC4 Preview",
      template: "product-management",
      contentLanguage: "ru",
    });
    const invalid = await server.invoke("likec4.preview", { source: "" });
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
