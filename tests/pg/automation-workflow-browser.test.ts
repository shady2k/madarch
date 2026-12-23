import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const route = "#automations/fill-from-sources";
const byText = (selector: string, text: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(text)})`;

async function openFrom(page: CdpPage, selector: string) {
  const link = `document.querySelector(${JSON.stringify(`${selector} a[href="${route}"]`)})`;
  await page.waitFor(`Boolean(${link})`);
  await page.evalJs(`${link}.click()`);
  await page.waitFor(`location.hash === ${JSON.stringify(route)}`);
}

async function checkLocale(
  page: CdpPage,
  url: string,
  width: number,
  lang: string,
  title: string,
  history: string,
  settings: string,
) {
  await page.setViewport(width, 850);
  await page.navigate(url);
  await page.waitFor("document.readyState === 'complete' && location.protocol === 'http:'");
  await page.evalJs(`localStorage.setItem('madarch.language', '${lang}')`);
  await page.navigate(`${url}/?locale-test=${lang}`);
  await openFrom(page, width === 1200 ? "main" : "header");
  await page.waitFor(
    `document.body.innerText.includes(${JSON.stringify(title)}) && document.body.innerText.includes(${JSON.stringify(history)})`,
  );
  await page.waitFor(`Boolean(document.querySelector('main form input[type="checkbox"]'))`);
  assert.equal(await page.evalJs("document.querySelector('main form').innerText.includes('JSON')"), false);
  const connect = lang === "en" ? "Connect source" : "Подключить источник";
  await page.waitFor(`Boolean(${byText("main button", connect)})`);
  assert.equal(await page.evalJs(`document.querySelector('main form input[type="text"]')`), null);
  assert.equal(await page.evalJs("document.documentElement.scrollWidth <= innerWidth"), true);
  const openSettings = byText("main button", settings);
  await page.waitFor(`Boolean(${openSettings})`);
  await page.evalJs(`${openSettings}.click()`);
  await page.waitFor(`Boolean(${byText("main button", connect)})`);
  await page.evalJs(`${byText("main button", connect)}.click()`);
  await page.waitFor(`location.hash === "#sources/connect" && Boolean(document.querySelector("main form"))`);
}

void test(
  "a fresh Product Management workspace offers source connection rather than a revision in both locales",
  { timeout: 90_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    try {
      await server.invoke("workspace.create", {
        name: "Workflow test",
        id: `flow-${crypto.randomUUID()}`,
        template: "product-management",
      });
      const page = await launchCdpPage();
      try {
        for (const [width, lang, title, history, settings] of [
          [1200, "en", "Fill from sources", "Run history", "Workflow settings"],
          [390, "ru", "Заполнение из источников", "История запусков", "Настройки процесса"],
        ] as const) {
          await checkLocale(page, server.url, width, lang, title, history, settings);
        }
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
