import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer } from "./ui-browser-cdp.test.ts";

void test("Events and Home render the shared collection in Chromium", { timeout: 60_000 }, async () => {
  const server = await startMemoryWebServer();
  try {
    await server.invoke("workspace.create", {
      name: "Events collection",
      template: "product-management",
      plugins: ["person"],
    });
    await server.invoke("person.create", { uid: "ada", name: "Ada Example", requestId: "person-first" });
    const page = await launchCdpPage();
    try {
      const collection = `document.querySelector('main [data-testid="collection-view"]')`;
      const event = `(${collection})?.querySelector('[data-testid="event-row"]')`;
      await page.setViewport(1284, 760);
      await page.navigate(`${server.url}/#events`);
      await page.waitFor(`Boolean((${event})?.closest('table'))`);
      const headers = await page.evalJs<string[]>(
        `Array.from((${collection}).querySelectorAll('thead th'), th => th.innerText.trim())`,
      );
      assert.deepEqual(headers.slice(0, 5), ["Time", "Event", "Result", "Author", "Run via"]);
      assert.equal(await page.evalJs(`Boolean((${collection}).querySelector('[data-testid="collection-day"]'))`), true);
      await page.setViewport(390, 760);
      await page.waitFor(`Boolean((${event})?.closest('[data-testid="mobile-record-list"]'))`);
      assert.equal(await page.evalJs(`document.documentElement.scrollWidth <= innerWidth`), true);
      await page.evalJs(`location.hash = "#?tab=changes"; void 0`);
      await page.waitFor(`Boolean((${event}) && document.querySelector('main a[href="#events"]'))`);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
