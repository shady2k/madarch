import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer } from "./ui-browser-cdp.test.ts";

async function verifyWidths(page: Awaited<ReturnType<typeof launchCdpPage>>, guide: string) {
  for (const width of [1284, 390]) {
    await page.setViewport(width, 760);
    const fits = await page.evalJs<boolean>(`(() => {
          const card = (${guide}).closest("section");
          const bounds = card.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= innerWidth && [...card.querySelectorAll("a")].every((link) => link.getBoundingClientRect().right <= bounds.right);
        })()`);
    assert.equal(fits, true, `starter card fits at ${String(width)} px`);
  }
}

async function verifySearch(page: Awaited<ReturnType<typeof launchCdpPage>>) {
  await page.evalJs(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))`);
  const search = `document.querySelector('input[data-testid="top-search"]')`;
  await page.waitFor(`Boolean(${search})`);
  await page.evalJs(
    `(() => { const input = ${search}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "People"); input.dispatchEvent(new Event("input", { bubbles: true })); })()`,
  );
  await page.waitFor(`Boolean(document.querySelector('.ui-search-results a[href="#catalog?q=person"]'))`);
}

void test("empty workspace guide and pinned empty type on desktop and mobile", { timeout: 60_000 }, async () => {
  const server = await startMemoryWebServer();
  try {
    await server.invoke("workspace.create", {
      name: "Empty workspace",
      template: "product-management",
      plugins: ["person"],
    });
    const page = await launchCdpPage();
    try {
      await page.navigate(server.url);
      const guide = `document.querySelector("main ol")`;
      await page.waitFor(`(${guide})?.children.length === 3`);
      await verifyWidths(page, guide);
      await page.setViewport(1284, 760);
      const people = `[...document.querySelectorAll('aside#app-nav .nav-scroll-groups a')].find((row) => row.querySelector('span')?.textContent === 'People')`;
      assert.equal(await page.evalJs(`Boolean(${people})`), false);
      await verifySearch(page);
      await page.evalJs(`document.querySelector('main a[href="#catalog"]').click()`);
      const pin = `document.querySelector('[data-testid="catalog-row-person"] button[aria-pressed]')`;
      await page.waitFor(`Boolean(${pin})`);
      await page.evalJs(`(${pin}).click()`);
      await page.waitFor(`Boolean(${people})`);
      assert.equal(await page.evalJs(`Boolean((${people}).querySelector('.nav-count'))`), false);
      await page.evalJs(`location.hash = ""`);
      await page.waitFor(`Boolean(${guide})`);
      await server.invoke("person.create", { uid: "ada", name: "Ada Example", requestId: "person-first" });
      await page.waitFor(`!(${guide})`);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
