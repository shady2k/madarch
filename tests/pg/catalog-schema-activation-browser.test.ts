import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type Page } from "playwright-core";
import { findChromium, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const archifyPreview = defineEntityTestOperation("archify.preview", graphRow);
const SCHEMA = '[data-testid="type-schema-diagram"]';
const ENGINES = ["mermaid", "archify", "likec4"] as const;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
type Engine = (typeof ENGINES)[number];

async function selectEngine(page: Page, engine: Engine): Promise<void> {
  if (engine === "mermaid") return;
  const section = page.locator(SCHEMA);
  const wide = section.getByTestId(`diagram-engine-switch-${engine}`);
  if (await wide.isVisible()) {
    await wide.click();
  } else {
    await section.getByTestId("diagram-engine-menu").click();
    await page.getByTestId(`diagram-engine-menu-${engine}`).click();
  }
}

function relatedNode(page: Page, engine: Engine) {
  const section = page.locator(SCHEMA);
  if (engine === "archify")
    return section.frameLocator('iframe[title="Archify"]').locator('[data-node-id$="file"] > rect.er-table');
  if (engine === "likec4") return section.locator('.react-flow__node[data-id$="file"]');
  return section.locator('[data-et="node"][data-diagram-id$="file"]');
}

async function checkEngine(page: Page, url: string, engine: Engine, theme: string): Promise<void> {
  await page.goto(`${url}/?ui=ru&theme=${theme}#catalog?q=repository`);
  await page.getByTestId("catalog-row-repository").locator('a[href*="type=repository.list"]').click();
  await page.locator(`html[data-theme="${theme}"] ${SCHEMA}`).waitFor();
  const preview =
    engine === "archify" ? page.waitForResponse((response) => response.url().includes(archifyPreview.name)) : undefined;
  await selectEngine(page, engine);
  if (preview) {
    const response = await preview;
    assert.ok(response.ok(), (await response.text()).slice(0, 450));
  }
  const node = relatedNode(page, engine);
  await node.scrollIntoViewIfNeeded();
  const artifacts = process.env.MADARCH_TEST_SCREENSHOT_DIR;
  if (artifacts)
    await page.screenshot({ path: `${artifacts}/schema-${String(page.viewportSize()?.width)}-${theme}-${engine}.png` });
  await node.click();
  await page.waitForURL(/type=file\.list/);
}

async function checkTheme(page: Page, url: string, theme: "dark" | "light"): Promise<void> {
  await page.evaluate((color) => {
    localStorage.setItem("madarch.color-theme", color);
  }, theme);
  for (const engine of ENGINES) await checkEngine(page, url, engine, theme);
}

void test("Russian catalog schema nodes open the related type in all engines", { timeout: 180_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(ops.create, {
      name: "Diagram navigation",
      plugins: ["repository", "file", "diagram"],
      contentLanguage: "ru",
    });
    await browserWorkspaceCalls(server)(ops.repository.list, {});
    await browserWorkspaceCalls(server)(ops.file.list, {});
    const browser = await chromium.launch({ executablePath: findChromium(), args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(15_000);
      await page.goto(`${server.url}/health`);
      assert.equal(
        (
          await page.request.post(`${server.url}/api/auth/local`, { data: {}, headers: { origin: server.url } })
        ).status(),
        204,
      );
      await page.evaluate(() => {
        localStorage.setItem("madarch.language", "ru");
      });
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        await checkTheme(page, server.url, "light");
        await checkTheme(page, server.url, "dark");
      }
    } finally {
      await browser.close();
    }
  } finally {
    await server.stop();
  }
});
