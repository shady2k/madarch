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
