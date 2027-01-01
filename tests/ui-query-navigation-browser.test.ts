import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../test-support/browser-workspace-operations.ts";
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
      await browserWorkspaceCalls(server)(ops.create, {
        name: "Navigation",
        template: "product-management",
        plugins: ["person"],
      });
      const page = await launchCdpPage();
      try {
        for (const [width] of VIEWPORTS) {
          await assertCollectionLinks(page, await openSidebar(page, server.url, width), []);
        }
        await browserWorkspaceCalls(server)(ops.person.create, {
          uid: "ada",
          name: "Ada Example",
          requestId: "person-ada",
        });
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

async function openRepositoryList(page: CdpPage, url: string) {
  const groups = await openSidebar(page, url, 1200);
  const link = `[...document.querySelectorAll('${groups} a')].find(a => a.querySelector('span')?.textContent === 'Repositories')`;
  await page.waitFor(`Boolean(${link})`);
  await page.evalJs(`(${link}).click()`);
  await page.waitFor(`!!document.querySelector('[data-layout-mode="list"] .ui-collection-view')`);
  assert.equal(await page.evalJs(`document.querySelector('main h1').textContent`), "Repositories");
  assert.equal(
    await page.evalJs(`!!document.querySelector('main [data-region="relations"], main [data-region="properties"]')`),
    false,
  );
}

async function checkListPanels(page: CdpPage) {
  const closeDialog = async () => {
    await page.evalJs(`document.querySelector('[role="dialog"] button[aria-label="Close"]').click()`);
    await page.waitFor(`!document.querySelector('[role="dialog"]')`);
  };
  await page.evalJs(`document.querySelector('[data-testid="view-tool-columns"]').click()`);
  await page.waitFor(`!!document.querySelector('[data-testid="view-inspector"]')`);
  await page.evalJs(`document.querySelector('[data-testid="inspector-done"]').click()`);
  await page.evalJs(`document.querySelector('[data-testid="view-about"]').click()`);
  await page.waitFor(`!!document.querySelector('[role="dialog"]')`);
  await closeDialog();
  const aboutType = `document.querySelector('main a[href*="type=repository.list"]')`;
  assert.ok(await page.evalJs(`${aboutType}.textContent.includes('About type')`));
  await page.evalJs(`${aboutType}.click()`);
  await page.waitFor(`!!document.querySelector('[data-testid="catalog-type-page"]')`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector('[role="dialog"]'))`), false);
  assert.equal(await page.evalJs(`location.hash.includes("type=repository.list")`), true);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="type-schema-diagram"]'))`);
  assert.equal(
    await page.evalJs(`Boolean(document.querySelector('[data-testid="type-page-tabs-records"]'))`),
    true,
    "type page must offer a records tab",
  );
  await page.evalJs(`history.back()`);
  await page.waitFor(`!!document.querySelector('[data-layout-mode="list"] .ui-collection-view')`);
}

async function checkScrollReturn(page: CdpPage) {
  const scroll = `document.querySelector('.shell-scroll')`;
  const row = `document.querySelector('main tbody tr:last-child button')`;
  const back = `document.querySelector('main a[href*="view.query"]')`;
  const before = await page.evalJs<number>(`(() => {
    ${scroll}.scrollTop = ${scroll}.scrollHeight;
    const top = ${scroll}.scrollTop;
    ${row}.click();
    return top;
  })()`);
  assert.ok(before > 0);
  await page.waitFor(`!!${back}`);
  await page.evalJs(`${back}.click()`);
  await page.waitFor(`!!${row} && ${scroll}.scrollTop === ${String(before)}`);
}

async function exerciseRepositoryList(page: CdpPage) {
  const count = `document.querySelector('[data-testid="view-count"]')?.textContent`;
  await page.waitFor(`${count}?.includes('205')`);
  const search = `document.querySelector('[data-testid="view-search-input"]')`;
  const setSearch = (value: string) =>
    page.evalJs(`(() => {
    const input = ${search};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await setSearch("no-matching-repository");
  await page.waitFor(`${count} === '0 of 0'`);
  await setSearch("madarch");
  const row = `[...document.querySelectorAll('main tbody button')].find(b => b.textContent === 'madarch')`;
  await page.waitFor(`Boolean(${row}) && ${count} === '1 of 1'`);
  await page.evalJs(`(${row}).click()`);
  await page.waitFor(`location.hash.startsWith('#object/code.repository/')`);
  await page.waitFor(`Boolean(document.querySelector('main a[href*="view.query"]'))`);
  await page.evalJs(`document.querySelector('main a[href*="view.query"]').click()`);
  await page.waitFor(`Boolean(${row}) && ${search}?.value === 'madarch'`);
}

void test("repository query stays a list on empty, single and large results", { timeout: 90_000 }, async () => {
  const server = await startMemoryWebServer();
  const page = await launchCdpPage();
  try {
    await browserWorkspaceCalls(server)(ops.create, {
      name: "List workspace",
      template: "product-management",
      plugins: ["repository"],
    });
    await browserWorkspaceCalls(server)(ops.repository.create, { name: "madarch", requestId: "repo-madarch" });
    for (let i = 1; i < 205; i++) {
      await browserWorkspaceCalls(server)(ops.repository.create, {
        name: `repo-${String(i)}`,
        requestId: `repo-${String(i)}`,
      });
    }
    await openRepositoryList(page, server.url);
    await checkListPanels(page);
    await checkScrollReturn(page);
    await exerciseRepositoryList(page);
  } finally {
    await page.close();
    await server.stop();
  }
});

void test("template task list and board are separate links and separately pinned", { timeout: 60_000 }, async () => {
  const server = await startMemoryWebServer();
  try {
    const pages = await seedTemplateNavigation(server);
    const page = await launchCdpPage();
    try {
      await verifyTemplatePins(page, server, pages);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});

async function seedTemplateNavigation(server: Awaited<ReturnType<typeof startMemoryWebServer>>) {
  const call = browserWorkspaceCalls(server);
  await call(ops.create, {
    name: "View navigation",
    template: "product-management",
    plugins: ["task"],
  });
  const defaults = await call(ops.navigation, {});
  const initial = defaults.navigation;
  assert.deepEqual(
    initial.views.filter(({ operation }) => operation === ops.task.list.name).map(({ view }) => view),
    ["default", "board"],
  );
  assert.ok(
    initial.views.every(
      ({ operation }) => operation !== ops.dataQuery.list.name && operation !== ops.savedView.list.name,
    ),
  );
  const causeId = (
    await call(ops.requirement.create, {
      requestId: "task-cause",
      identifier: "FR-TASK-CAUSE",
      statement: "Task fixture requirement",
    })
  ).value.entity.id;
  await call(ops.task.create, { causeId, title: "Sample task", status: "todo", requestId: "nav-task" });
  return initial.pages;
}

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
  await browserWorkspaceCalls(server)(ops.updateNavigation, { pages: [...pages], views: [] });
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
