import { z } from "zod";
import { eventsListOperation } from "../../packages/contracts/graph/src/operations.ts";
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
  await page.waitFor(`Array.from(document.querySelectorAll('main details:not([open]) > summary'))
          .some(summary => summary.textContent === 'Technical data (JSON)')`);
  assert.equal(decodeURIComponent(await page.evalJs<string>(`location.hash`)).split("?")[0], decodeURIComponent(href));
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

async function assertDesktopHeaders(page: Awaited<ReturnType<typeof launchCdpPage>>, collection: string) {
  const headers = await page.evalJs<string[]>(
    `Array.from((${collection}).querySelectorAll('thead th'), th => th.innerText.trim())`,
  );
  assert.deepEqual(headers.slice(0, 7), [
    "Date and time",
    "Event",
    "Result",
    "Executor",
    "On behalf of",
    "Source",
    "Duration",
  ]);
}

void test("Events and Home render the shared collection in Chromium", { timeout: 180_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
      name: "Events collection",
      template: "product-management",
    });
    await changeDefaultView(server);
    const page = await launchCdpPage();
    try {
      const collection = `document.querySelector('main [data-testid="collection-view"]')`;
      const event = `(${collection})?.querySelector('[data-testid="event-row"]')`;
      await page.setViewport(1284, 760);
      await page.navigate(`${server.url}/#events`);
      await loginOnEvents(page);
      await page.waitFor(`Boolean((${event})?.closest('table'))`, 60_000);
      await assertDesktopHeaders(page, collection);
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

const saveView = defineEntityTestOperation(
  "saved-view.save",
  z.object({ view: z.object({ ref: z.object({ id: z.string() }), version: z.number(), isDefault: z.boolean() }) }),
);

async function changeDefaultView(server: Awaited<ReturnType<typeof startBrowserServer>>, queryTitle?: string) {
  const call = browserWorkspaceCalls(server);
  const queries = await eventsListOperation.call(
    { invoke: (name, input) => server.invoke(name, graphRow.parse(input)) },
    {
      category: "technical",
      topic: "entity.created",
      entityType: "data-query",
      limit: 100,
    },
  );
  const target = queries.items.find(
    (item) => item["purpose"] === "system-initialization" && (!queryTitle || item["summary"] === queryTitle),
  );
  const queryId = target?.["entityId"];
  assert.ok(typeof queryId === "string");
  const view = {
    source: { entityKind: "view.query", id: queryId },
    title: "Проверка вида по умолчанию",
    settings: { display: "table", density: "normal" },
  };
  const created = await call(saveView, { ...view, requestId: "test-create-view", isDefault: false });
  const updated = await call(saveView, {
    ...view,
    requestId: "test-update-view",
    id: created.view.ref.id,
    expectedVersion: created.view.version,
    isDefault: true,
  });
  assert.equal(updated.view.isDefault, true);
}

async function assertRussianEventDetail(page: Awaited<ReturnType<typeof launchCdpPage>>) {
  const rows = `Array.from(document.querySelectorAll('[data-testid="event-row"]'))`;
  const updated = `${rows}.find(row => row.querySelector('a[href*="test-update-view"]'))`;
  await page.waitFor(`Boolean(${updated})`, 60_000);
  assert.equal(await page.evalJs(`${rows}.some(row => row.textContent.includes("Системная инициализация"))`), false);
  await page.evalJs(`(${updated}).click(); void 0`);
  const detail = `document.querySelector('[data-testid="event-domain-change"]')`;
  await page.waitFor(`Boolean(${detail}) && /Вид по умолчанию|isDefault/.test(${detail}.textContent)`);
  assert.equal(await page.evalJs(`Boolean(${detail}.querySelector('a[href]'))`), true);
}

async function assertAllTabOnMobile(page: Awaited<ReturnType<typeof launchCdpPage>>) {
  await page.setViewport(390, 844);
  const all = `Array.from(document.querySelectorAll('main [role="tab"]'))
    .find(tab => tab.textContent.trim() === 'Все')`;
  await page.waitFor(`Boolean(${all})`);
  assert.ok(
    await page.evalJs(`(() => {
    const tab = ${all};
    const bounds = tab.getBoundingClientRect();
    const list = tab.closest('[role="tablist"]').getBoundingClientRect();
    return bounds.width > 0 && bounds.left >= list.left && bounds.right <= list.right;
  })()`),
  );
  await page.evalJs(`(${all}).click(); void 0`);
  await page.waitFor(`(${all}).getAttribute('aria-selected') === 'true'`);
  await page.setViewport(1440, 900);
}

async function assertTechnicalTitles(page: Awaited<ReturnType<typeof launchCdpPage>>) {
  await page.evalJs(`location.hash = "#events"; void 0`);
  const technical = `Array.from(document.querySelectorAll('main [role="tab"]'))
    .find(element => element.textContent.trim() === 'Технические')`;
  await page.waitFor(`Boolean(${technical})`);
  await page.evalJs(`(${technical}).click(); void 0`);
  const search = `document.querySelector('main input[placeholder="Поиск по событиям"]')`;
  await page.waitFor(`Boolean(${search})`);
  await page.evalJs(`(() => {
    const input = ${search};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Сервисы");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const titles = `Array.from(document.querySelectorAll('[data-testid="event-row"]'), row => row.textContent)`;
  await page.waitFor(
    `${titles}.some(text => text.includes('Системная инициализация') && text.includes('Сервисы'))`,
    30_000,
  );
  assert.ok((await page.evalJs<string[]>(titles)).every((text) => !text.includes("Services")));
}

void test(
  "Events shows a PostgreSQL view change and keeps Russian initialization in Technical",
  { timeout: 180_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
        name: "Russian events collection",
        template: "product-management",
        contentLanguage: "ru-RU",
        plugins: ["person"],
      });
      await changeDefaultView(server, "Сервисы");
      const page = await launchCdpPage();
      try {
        await page.navigate(server.url);
        await page.evalJs(`localStorage.setItem('madarch.language', 'ru'); void 0`);
        await page.navigate(`${server.url}/#events`);
        await loginOnEvents(page);
        await assertRussianEventDetail(page);
        await assertTechnicalTitles(page);
        await assertAllTabOnMobile(page);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
