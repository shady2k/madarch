import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const panel = '[data-settings-section="plugins"]';
const search = `document.querySelector(${JSON.stringify(`${panel} input[type="search"]`)})`;
const rows = `${panel} [role="switch"]`;
const toggle = (label: string) =>
  `[...document.querySelectorAll(${JSON.stringify(rows)})].find(el => el.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const button = (label: string) =>
  `[...document.querySelectorAll(${JSON.stringify(`${panel} button`)})].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;

async function query(page: CdpPage, text: string) {
  await page.evalJs(`(() => {
    const input = ${search};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}

async function verifyDesktop(page: CdpPage, url: string, task: string, graph: string) {
  await page.setViewport(1440, 850);
  await page.navigate(`${url}/#settings?section=plugins`);
  await page.waitFor(`Boolean(${toggle(task)})`);
  for (const title of ["Entities", "Fill and sources", "Interface and pages", "Platform and storage"]) {
    assert.equal(await page.evalJs(`document.body.innerText.includes(${JSON.stringify(title)})`), true, title);
  }
  assert.equal(await page.evalJs("document.documentElement.scrollWidth <= innerWidth"), true);
  await query(page, task);
  await page.waitFor(
    `Array.from(document.querySelectorAll(${JSON.stringify(rows)})).every(el => el.getAttribute('aria-label').toLowerCase().includes(${JSON.stringify(task.toLowerCase())}))`,
  );
  const needed = `(${toggle(task)}).closest('li').innerText`;
  assert.ok((await page.evalJs<string>(needed)).includes(graph));
  await page.evalJs(`(${toggle(task)}).click()`);
  await page.waitFor(`Boolean(${button("Enable")})`);
  await page.evalJs(`(${button("Enable")}).click()`);
  await page.waitFor(`(${toggle(task)})?.getAttribute('aria-checked') === 'true'`);
}

async function verifyMobile(page: CdpPage, url: string, task: string, graph: string, settings: string) {
  await page.setViewport(390, 850);
  await page.evalJs('localStorage.setItem("madarch.language", "ru")');
  await page.navigate(`${url}/?locale-test=ru#settings?section=plugins`);
  await page.waitFor(`Boolean(${toggle(graph)}) && document.body.innerText.includes('Сущности')`);
  assert.equal(await page.evalJs("document.documentElement.scrollWidth <= innerWidth"), true);
  assert.equal(await page.evalJs(`(${toggle(graph)}).disabled`), true);
  assert.ok((await page.evalJs<string>(`(${toggle(graph)}).closest('li').innerText`)).includes(task));
  assert.equal(await page.evalJs(`(${toggle(settings)}).disabled`), true);
  assert.ok((await page.evalJs<string>(`(${toggle(settings)}).closest('li').innerText`)).includes("Нужен для доступа"));
  await page.evalJs(`(${button("Фильтры")}).click()`);
  await page.evalJs(`(${button("Выключен")}).click()`);
  await page.waitFor(`!(${toggle(task)})`);
  assert.ok((await page.evalJs<number>(`document.querySelectorAll(${JSON.stringify(rows)}).length`)) > 0);
  assert.equal(
    await page.evalJs(
      `Array.from(document.querySelectorAll(${JSON.stringify(rows)})).every(el => el.getAttribute('aria-checked') === 'false')`,
    ),
    true,
  );
  assert.equal(
    await page.evalJs(
      `Array.from(document.querySelectorAll(${JSON.stringify(rows)})).every(
        (el) => !/(Включён|Выключен|Системный)/.test(el.closest('li').innerText),
      )`,
    ),
    true,
  );
  await page.evalJs(`(${button("Включён")}).click()`);
  await page.waitFor(`Boolean(${toggle(task)})`);
  await page.evalJs(`(${toggle(task)}).click()`);
  await page.waitFor(`Boolean(${button("Выключить")})`);
  await page.evalJs(`(${button("Выключить")}).click()`);
  await page.waitFor(`!(${toggle(task)})`);
}

const workspacePlugins = defineEntityTestOperation(
  "workspace.plugins",
  z.object({
    plugins: z.array(z.object({ id: z.string(), title: z.string(), enabled: z.boolean() })),
  }),
);

void test(
  "workspace plugin settings apply dependencies and persist changes at desktop and mobile widths",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, { name: "Plugin settings test" });
      const readPlugins = async () => (await browserWorkspaceCalls(server)(workspacePlugins, {})).plugins;
      const initial = await readPlugins();
      const title = (id: string) => {
        const entry = initial.find((plugin) => plugin.id === id);
        assert.ok(entry, id);
        return entry.title;
      };
      const page = await launchCdpPage();
      try {
        await verifyDesktop(page, server.url, title("task"), title("graph"));
        assert.equal((await readPlugins()).find((p) => p.id === "graph")?.enabled, true);
        await verifyMobile(page, server.url, title("task"), title("graph"), title("page.settings"));
        assert.equal((await readPlugins()).find((p) => p.id === "task")?.enabled, false);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
