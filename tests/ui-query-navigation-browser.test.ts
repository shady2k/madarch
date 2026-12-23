import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const VIEWPORTS = [
  [1200, ".ui-collection-view table tbody"],
  [390, '.ui-collection-view [data-testid="mobile-record-list"]'],
] as const;

async function openSidebar(page: CdpPage, url: string, width: number): Promise<string> {
  await page.setViewport(width, 850);
  await page.navigate(url);
  if (width === 390) {
    await page.waitFor(`Boolean(document.querySelector('[data-testid="phone-menu"]'))`);
    await page.evalJs(`document.querySelector('[data-testid="phone-menu"]').click()`);
  }
  const root = width === 390 ? ".sheet-drawer" : "aside#app-nav";
  const sidebar = `${root} .ui-sidebar`;
  await page.waitFor(`Boolean(document.querySelector('${sidebar} [data-section="top"] a[href="#catalog"]'))`);
  return `${sidebar} [data-section="groups"]`;
}

async function assertCollectionLinks(page: CdpPage, groups: string, expectedLabels: readonly string[]) {
  const links = await page.evalJs<{ label: string; href: string }[]>(
    `[...document.querySelectorAll('${groups} a')].map((a) => ({label: a.querySelector('span')?.textContent, href: a.getAttribute('href')}))`,
  );
  assert.ok(
    links.every(({ href }) => href.startsWith("#object/")),
    JSON.stringify(links),
  );
  assert.deepEqual(
    links.map(({ label }) => label),
    expectedLabels,
  );
}

void test(
  "sidebar shows only navigable collections in empty and populated workspaces",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await server.invoke("workspace.create", {
        name: "Navigation",
        template: "product-management",
        plugins: ["person"],
      });
      const page = await launchCdpPage();
      try {
        for (const [width] of VIEWPORTS) {
          await assertCollectionLinks(page, await openSidebar(page, server.url, width), []);
        }
        await server.invoke("person.create", { uid: "ada", name: "Ada Example", requestId: "person-ada" });
        for (const [width, records] of VIEWPORTS) {
          const groups = await openSidebar(page, server.url, width);
          const people = `[...document.querySelectorAll('${groups} a')].find((link) => link.querySelector('span')?.textContent === 'People')`;
          await page.waitFor(`Boolean((${people}))`);
          await assertCollectionLinks(page, groups, ["People"]);
          const href = await page.evalJs<string>(`(${people}).getAttribute('href')`);
          await page.evalJs(`(${people}).click()`);
          await page.waitFor(`location.hash === ${JSON.stringify(href)}`);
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
  },
);

void test("template task list and board are separate links and separately pinned", { timeout: 60_000 }, async () => {
  const server = await startMemoryWebServer();
  try {
    await server.invoke("workspace.create", {
      name: "View navigation",
      template: "product-management",
      plugins: ["task"],
    });
    const defaults = await server.invoke("workspace.navigation", {});
    const initial = defaults.navigation as { pages: string[]; views: { operation: string; view: string }[] };
    assert.deepEqual(
      initial.views.filter(({ operation }) => operation === "task.list").map(({ view }) => view),
      ["default", "board"],
    );
    assert.ok(
      initial.views.every(({ operation }) => operation !== "data-query.list" && operation !== "saved-view.list"),
    );
    await server.invoke("task.create", { title: "Sample task", status: "todo", requestId: "nav-task" });
    const page = await launchCdpPage();
    try {
      await verifyTemplatePins(page, server, initial.pages);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});

async function verifyTemplatePins(
  page: CdpPage,
  server: Awaited<ReturnType<typeof startMemoryWebServer>>,
  pages: readonly string[],
) {
  const groups = await openSidebar(page, server.url, 1200);
  const board = `document.querySelector('${groups} a[href$="?view=board"]')`;
  await page.waitFor(`Boolean(${board})`);
  const boardHref = await page.evalJs<string>(`${board}.getAttribute('href')`);
  const [listHref] = boardHref.split("?");
  assert.ok(listHref);
  const list = `document.querySelector(${JSON.stringify(`${groups} a[href="${listHref}"]`)})`;
  await page.waitFor(`Boolean(${list})`);
  await page.evalJs(`${board}.click()`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="collection-board"]'))`);
  const pin = `document.querySelector('main [aria-label="Pin Task board to sidebar"]')`;
  await page.waitFor(`Boolean(${pin})`);
  await page.evalJs(`${pin}.click()`);
  await page.evalJs(`${list}.click()`);
  await page.waitFor(
    `Boolean(document.querySelector('.ui-collection-view table')) && !document.querySelector('[data-testid="collection-board"]')`,
  );
  const pinList = `document.querySelector('main [aria-label="Pin Tasks to sidebar"]')`;
  await page.waitFor(`Boolean(${pinList})`);
  await page.evalJs(`${pinList}.click()`);
  await server.invoke("workspace.update-navigation", { pages, views: [] });
  await openSidebar(page, server.url, 1200);
  await page.waitFor(`Boolean(${board} && ${list})`);
  await page.evalJs(`${board}.click()`);
  const unpin = `document.querySelector('main [aria-label="Unpin Task board from sidebar"]')`;
  await page.waitFor(`Boolean(${unpin})`);
  await page.evalJs(`${unpin}.click()`);
  await page.waitFor(`!${board} && Boolean(${list})`);
  await page.navigate(`${server.url}/${boardHref}`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="collection-board"]'))`);
}
