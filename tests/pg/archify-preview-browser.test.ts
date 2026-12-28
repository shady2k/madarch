import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { buildErdDocument } from "../../plugins/renderer/archify/src/document.ts";
import { PG_URL } from "./pg-helpers.ts";

void test("Archify preview renders an ERD in the diagram page", { timeout: 110_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await server.invoke("workspace.create", {
      name: "Archify Preview",
      template: "product-management",
      contentLanguage: "ru",
    });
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
    const preview = await server.invoke("archify.preview", { source });
    assert.match(String(preview.html), /<svg[\s>]/);
    await server.invoke("diagram.create", {
      requestId: "r-archify",
      id: "dgm-archify",
      title: "Заказы",
      format: "archify",
      content: source,
    });
    const css = await fetch(`${server.url}/web.css`);
    assert.match(css.headers.get("content-type") ?? "", /^text\/css/);
    const page = await launchCdpPage();
    try {
      assert.equal(await page.evalJs<number>("1 + 1"), 2);
      await page.navigate(server.url);
      await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
      assert.equal(
        await page.evalJs<number>(
          `fetch('/api/auth/local', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}).then(r=>r.status)`,
        ),
        204,
      );
      await page.evalJs(`localStorage.setItem("madarch.language", "ru")`);
      await page.navigate(`${server.url}/?ui=ru#catalog?type=requirement.list`);
      const engine = `[...document.querySelectorAll('[data-testid="diagram-engine-switch"] button')].find(button => button.textContent.trim() === 'Archify')`;
      await page.setViewport(1440, 900);
      await page.waitFor(engine, 75_000);
      await page.waitFor(
        `(() => { const button = ${engine}; if (!button) return false; button.click(); return true; })()`,
      );
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        await page.setViewport(width, height);
        await page.evalJs(`document.documentElement.dataset.theme = 'dark'`);
        await page
          .waitFor(
            `document.querySelector('[data-testid="type-schema-diagram"] iframe[title="Archify"]')?.srcdoc.includes('<svg')`,
            75_000,
          )
          .catch(async (cause: unknown) => {
            const visible = await page.evalJs<string>(`document.body.innerText.slice(0, 500)`);
            throw new Error(`Archify iframe did not appear. Page: ${visible}`, { cause });
          });
        if (process.env.MADARCH_TEST_SCREENSHOT_DIR) {
          await page.screenshot(`${process.env.MADARCH_TEST_SCREENSHOT_DIR}/archify-${width}.png`);
        }
      }
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
