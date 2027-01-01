import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PG_URL } from "./pg-helpers.ts";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";

void test("creating a PostgreSQL workspace opens source onboarding", { timeout: 60_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    const page = await launchCdpPage();
    try {
      await page.navigate(server.url);
      await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
      await page.evalJs('localStorage.setItem("madarch.language", "ru"); void 0');
      await page.navigate(server.url);
      const login = `document.querySelector('[data-testid="owner-login"] button')`;
      await page.waitFor(`Boolean(${login})`);
      await page.evalJs(`(${login}).click()`);
      const template = `document.querySelector('[data-testid="onboarding-template"]')`;
      await page.waitFor(`Boolean(${template})`);
      await page.evalJs(`(${template}).focus()`);
      await page.pressKey("Enter");
      const product = `document.querySelector('[data-testid="onboarding-template-product-management"]')`;
      await page.waitFor(`Boolean(${product})`);
      await page.evalJs(`(${product}).click()`);
      await page.waitFor(`(${template}).getAttribute('aria-label').includes('Система управления продуктом')`);
      const tabs = `[...document.querySelectorAll('[role="tab"]')].filter(tab => tab.textContent.trim() === 'Начало работы')`;
      await page.waitFor(`(${tabs}).length === 1`);
      await page.evalJs(`(${template}).closest('form').querySelector('[type="submit"]').click()`);
      await page.waitFor(
        `location.hash === '#onboarding' && Boolean(document.querySelector('[data-testid="onboarding-source-type"]'))`,
        40_000,
      );
      await page.waitFor(`(${tabs}).some(tab => tab.getAttribute('aria-selected') === 'true')`);
      assert.equal(await page.evalJs<number>(`(${tabs}).length`), 1);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});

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
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(ops.create, {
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
      await browserWorkspaceCalls(server)(ops.person.create, {
        uid: "ada",
        name: "Ada Example",
        requestId: "person-first",
      });
      await page.waitFor(`!(${guide})`);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});

void test("two PostgreSQL home tabs stay idle and receive the first record", { timeout: 120_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(ops.create, {
      name: "Live workspace",
      template: "product-management",
      plugins: ["person"],
    });
    const first = await launchCdpPage();
    try {
      const second = await launchCdpPage();
      try {
        await verifyLiveTabs([first, second], server);
      } finally {
        await second.close();
      }
    } finally {
      await first.close();
    }
  } finally {
    await server.stop();
  }
});

async function verifyLiveTabs(
  tabs: readonly Awaited<ReturnType<typeof launchCdpPage>>[],
  server: Awaited<ReturnType<typeof startBrowserServer>>,
) {
  const guide = 'document.querySelector("main ol")';
  for (const tab of tabs) {
    await tab.navigate(server.url);
    await tab.waitFor(`Boolean(${guide})`, 30_000);
  }
  const reads = `performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname === '/api/operations/invoke').length`;
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  const before = await Promise.all(tabs.map((tab) => tab.evalJs<number>(reads)));
  await new Promise((resolve) => setTimeout(resolve, 60_000));
  assert.deepEqual(await Promise.all(tabs.map((tab) => tab.evalJs<number>(reads))), before);
  await browserWorkspaceCalls(server)(ops.person.create, {
    uid: "first",
    name: "First Person",
    requestId: "live-first",
  });
  await Promise.all(tabs.map((tab) => tab.waitFor(`!(${guide})`)));
}
