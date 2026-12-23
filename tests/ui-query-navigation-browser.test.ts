import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer } from "./ui-browser-cdp.test.ts";

void test("a workspace template makes People open its own list from the sidebar", { timeout: 60_000 }, async () => {
  const server = await startMemoryWebServer();
  try {
    await server.invoke("workspace.create", {
      name: "Navigation",
      template: "product-management",
      plugins: ["person"],
    });
    await server.invoke("person.create", { uid: "ada", name: "Ada Example", requestId: "person-ada" });
    const page = await launchCdpPage();
    try {
      await page.navigate(server.url);
      const people = `[...document.querySelectorAll('.ui-sidebar [data-section="groups"] a')].find((link) => link.querySelector('span')?.textContent === 'People')`;
      await page.waitFor(`Boolean((${people}))`);
      await page.waitFor(`(${people})?.getAttribute('href')?.startsWith('#object/view.query/')`, 5000);
      const href = await page.evalJs<string>(`(${people}).getAttribute('href')`);
      await page.evalJs(`(${people}).click()`);
      assert.equal(await page.evalJs("location.hash"), href);
      for (const [width, records] of [
        [1200, ".ui-collection-view table tbody"],
        [390, '.ui-collection-view [data-testid="mobile-record-list"]'],
      ] as const) {
        await page.setViewport(width, 850);
        await page.navigate(`${server.url}/${href}`);
        const record = `[...document.querySelectorAll(${JSON.stringify(`${records} button, ${records} a`)})].find((el) => el.textContent === 'Ada Example')`;
        await page.waitFor(`Boolean((${record}))`, 5000);
        await page.evalJs(`(${record}).click()`);
        await page.waitFor(`location.hash.startsWith('#object/org.person/')`);
      }
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
