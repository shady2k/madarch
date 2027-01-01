import {
  browserWorkspaceCalls,
  browserWorkspaceOps as ops,
  browserAutomationOps as automation,
} from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const workflowRoute = "#automations/fill-from-sources";
const runRoute = `${workflowRoute}/run`;
const settingsRoute = `${workflowRoute}/settings`;
const byText = (selector: string, text: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(text)})`;

async function openFrom(page: CdpPage, selector: string) {
  const link = `document.querySelector(${JSON.stringify(`${selector} a[href="${runRoute}"]`)})`;
  await page.waitFor(`Boolean(${link})`);
  await page.evalJs(`${link}.click()`);
  await page.waitFor(`location.hash === ${JSON.stringify(runRoute)}`);
}

type Labels = { connect: string; back: string; settings: string; trigger: string; save: string };
const LABELS: Readonly<Record<string, Labels>> = {
  en: {
    connect: "Connect source",
    back: "Back to workflow",
    settings: "Workflow settings",
    trigger: "Trigger",
    save: "Save",
  },
  ru: {
    connect: "Подключить источник",
    back: "К процессу",
    settings: "Настройки процесса",
    trigger: "Триггер",
    save: "Сохранить",
  },
};

async function checkRunForm(page: CdpPage, title: string, history: string, labels: Labels, tabTitle: string) {
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(title)})`);
  await page.waitFor(
    `[...document.querySelectorAll('[role="tab"]')].some(el => el.textContent.trim() === ${JSON.stringify(tabTitle)})`,
  );
  assert.equal(
    await page.evalJs(
      `[...document.querySelectorAll('[role="tab"]')].some(el => /·\\s*(run|settings)$/.test(el.textContent.trim()))`,
    ),
    false,
  );
  assert.equal(await page.evalJs(`document.body.innerText.includes(${JSON.stringify(history)})`), false);
  await page.waitFor(`Boolean(document.querySelector('main form input[type="checkbox"]'))`);
  assert.equal(await page.evalJs("document.querySelector('main form').innerText.includes('JSON')"), false);
  await page.waitFor(`Boolean(${byText("main button", labels.connect)})`);
  assert.equal(await page.evalJs(`document.querySelector('main form input[type="text"]')`), null);
  assert.equal(await page.evalJs("document.documentElement.scrollWidth <= innerWidth"), true);
  await page.evalJs(`${byText("main a, main button", labels.back)}.click()`);
  await page.waitFor(`location.hash === ${JSON.stringify(workflowRoute)}`);
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(history)})`);
  await page.waitFor(
    `(document.querySelector("main")?.innerText.split(${JSON.stringify(title)}).length ?? 0) - 1 >= 2`,
  );
  if (labels === LABELS.ru) {
    assert.equal(await page.evalJs('document.body.innerText.includes("Fill from sources")'), false);
  }
}

async function checkSettings(page: CdpPage, labels: Labels) {
  const settings = byText("main a, main button", labels.settings);
  await page.waitFor(`Boolean(${settings})`);
  await page.evalJs(`${settings}.click()`);
  await page.waitFor(
    `location.hash === ${JSON.stringify(settingsRoute)} && Boolean(document.querySelector("main form"))`,
  );
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(labels.trigger)})`);
  await page.waitFor(`Boolean(${byText("main button", labels.save)})`);
  await page.waitFor(`Boolean(${byText("main button", labels.connect)})`);
  await page.evalJs(`${byText("main button", labels.connect)}.click()`);
  await page.waitFor(`location.hash === "#sources/connect" && Boolean(document.querySelector("main form"))`);
}

async function checkLocale(
  page: CdpPage,
  url: string,
  width: number,
  lang: string,
  title: string,
  history: string,
  tabTitle: string,
) {
  const labels = LABELS[lang] ?? LABELS.en;
  if (!labels) throw new Error(`Missing labels for ${lang}`);
  await page.setViewport(width, 850);
  await page.navigate(url);
  await page.waitFor("document.readyState === 'complete' && location.protocol === 'http:'");
  await page.evalJs(`localStorage.setItem('madarch.language', '${lang}')`);
  await page.navigate(`${url}/?locale-test=${lang}`);
  await openFrom(page, width === 1200 ? "main" : "header");
  await checkRunForm(page, title, history, labels, tabTitle);
  await checkSettings(page, labels);
}

void test(
  "a fresh Product Management workspace offers source connection rather than a revision in both locales",
  { timeout: 90_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    try {
      await browserWorkspaceCalls(server)(ops.create, {
        name: "Workflow test",
        id: `flow-${crypto.randomUUID()}`,
        template: "product-management",
      });
      await browserWorkspaceCalls(server)(automation.ensureDefaults, {});
      const rules = await browserWorkspaceCalls(server)(automation.rules, {});
      const rule = rules.items.find((item) => item.ruleId === "fill-from-sources");
      assert.ok(rule);
      await browserWorkspaceCalls(server)(automation.startRun, {
        id: rule.ruleId,
        revision: rule.revision,
        input: { source: {} },
      });
      const page = await launchCdpPage();
      try {
        for (const [width, lang, title, history, tabTitle] of [
          [1200, "en", "Fill from sources", "Run history", "Fill from sources · Run parameters"],
          [390, "ru", "Заполнение из источников", "История запусков", "Заполнение из источников · Параметры запуска"],
        ] as const) {
          await checkLocale(page, server.url, width, lang, title, history, tabTitle);
        }
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
