import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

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

async function loginOnEvents(page: Awaited<ReturnType<typeof launchCdpPage>>) {
  const login = `document.querySelector('[data-testid="owner-login"] button')`;
  await page.waitFor(`Boolean(${login})`, 60_000);
  await page.evalJs(`(${login}).click(); void 0`);
  await page.waitFor(`Boolean(document.querySelector("aside#app-nav"))`, 60_000);
  await page.evalJs(`location.hash = "#events"; void 0`);
}

const createPerson = defineEntityTestOperation("person.create", graphRow);

void test("Events and Home render the shared collection in Chromium", { timeout: 180_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
      name: "Events collection",
      template: "product-management",
      plugins: ["person"],
    });
    await browserWorkspaceCalls(server)(createPerson, { uid: "ada", name: "Ada Example", requestId: "person-first" });
    const page = await launchCdpPage();
    try {
      const collection = `document.querySelector('main [data-testid="collection-view"]')`;
      const event = `(${collection})?.querySelector('[data-testid="event-row"]')`;
      await page.setViewport(1284, 760);
      await page.navigate(`${server.url}/#events`);
      await loginOnEvents(page);
      await page.waitFor(`Boolean((${event})?.closest('table'))`, 60_000);
      const headers = await page.evalJs<string[]>(
        `Array.from((${collection}).querySelectorAll('thead th'), th => th.innerText.trim())`,
      );
      assert.deepEqual(headers.slice(0, 6), ["Date and time", "Event", "Result", "Author", "Source", "Duration"]);
      assert.equal(
        await page.evalJs(`Boolean((${collection}).querySelector('[data-testid="collection-day"]'))`),
        false,
      );
      await checkDetail(page, server.url, event);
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

void test("Russian workspace seed publishes localized default names in Events", { timeout: 180_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
      name: "Russian events collection",
      template: "product-management",
      contentLanguage: "ru-RU",
      plugins: ["person"],
    });
    const page = await launchCdpPage();
    try {
      await page.navigate(server.url);
      await page.evalJs(`localStorage.setItem('madarch.language', 'ru'); void 0`);
      await page.navigate(`${server.url}/#events`);
      await loginOnEvents(page);
      const rows = `Array.from(document.querySelectorAll('[data-testid="event-row"]'), row => row.textContent)`;
      await page.waitFor(`${rows}.some(text => text.includes('Сервисы') || text.includes('Services'))`, 60_000);
      const titles = await page.evalJs<string[]>(rows);
      assert.ok(titles.filter((text) => text.includes("Сервисы")).length >= 2);
      assert.ok(titles.every((text) => !text.includes("Services")));
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
