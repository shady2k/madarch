import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer } from "./ui-browser-cdp.test.ts";

async function checkDetail(page: Awaited<ReturnType<typeof launchCdpPage>>, url: string, row: string) {
  const href = await page.evalJs<string>(`(${row}).querySelector('a').getAttribute('href')`);
  assert.match(href, /^#events\/.+/);
  await page.evalJs(`(${row}).querySelector('a').click(); void 0`);
  await page.waitFor(`Boolean(document.querySelector('main details:not([open])')) &&
        document.querySelector('main details summary')?.textContent === 'Technical data (JSON)'`);
  assert.equal(await page.evalJs(`location.hash`), href);
  await page.navigate(`${url}/${href}`);
  await page.waitFor(`Boolean(document.querySelector('main details:not([open])'))`);
  await page.evalJs(`location.hash = "#events"; void 0`);
}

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
      assert.deepEqual(headers.slice(0, 6), ["Time", "Event", "Result", "Actor", "On behalf of", "Source"]);
      assert.equal(await page.evalJs(`Boolean((${collection}).querySelector('[data-testid="collection-day"]'))`), true);
      await checkDetail(page, server.url, event);
      await page.setViewport(390, 760);
      await page.waitFor(`Boolean((${event})?.closest('[data-testid="mobile-record-list"]'))`);
      assert.equal(await page.evalJs(`document.documentElement.scrollWidth <= innerWidth`), true);
      const mobileLabels = await page.evalJs<string[]>(
        `Array.from((${event}).querySelectorAll('[data-testid="mobile-record-fields"] dt'), dt => dt.textContent.trim())`,
      );
      assert.deepEqual(mobileLabels, ["Time:", "Actor:", "On behalf of:", "Source:"]);
      assert.equal(await page.evalJs(`Boolean((${event}).querySelector('.sr-only'))`), false);
      await page.evalJs(`location.hash = "#?tab=changes"; void 0`);
      await page.waitFor(`Boolean((${event}) && document.querySelector('main a[href="#events"]'))`);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
