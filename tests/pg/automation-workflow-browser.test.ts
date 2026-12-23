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

async function saveSettings(page: CdpPage) {
  const trigger = byText("main button", "Trigger: Manual only");
  await page.waitFor(`Boolean(${trigger})`);
  const point = await page.evalJs<{ x: number; y: number }>(
    `(() => { const r = (${trigger}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`,
  );
  await page.clickPoint(point.x, point.y);
  const event = byText("[role=menuitemradio], [role=menuitem], button", "On event");
  await page.waitFor(`Boolean(${event})`);
  await page.evalJs(`${event}.click()`);
  await page.waitFor("document.querySelectorAll('main form input[type=text]').length === 2");
  await page.evalJs(`(() => {
            const form = document.querySelector('main form');
            const [topic] = form.querySelectorAll('input[type=text]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(topic, 'source.changed');
            topic.dispatchEvent(new Event('input', { bubbles: true }));
            form.querySelector('input[type=checkbox]').click();
          })()`);
  await page.waitFor("!document.querySelector('main form button[type=submit]').disabled");
  await page.evalJs("document.querySelector('main form button[type=submit]').click()");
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
  assert.equal(await page.evalJs("document.querySelector('main form input[type=text]').value"), "HEAD");
  assert.equal(await page.evalJs("document.documentElement.scrollWidth <= innerWidth"), true);
  const openSettings = byText("main button", settings);
  await page.waitFor(`Boolean(${openSettings})`);
  await page.evalJs(`${openSettings}.click()`);
  if (lang === "en") {
    await saveSettings(page);
  } else {
    await page.waitFor("document.querySelectorAll('main form input[type=text]').length === 2");
    assert.equal(await page.evalJs("document.querySelector('main form input[type=text]').value"), "source.changed");
    assert.equal(await page.evalJs("document.querySelectorAll('main form input:checked').length"), 1);
  }
}

void test(
  "a fresh Product Management workspace opens and configures its typed workflow in both locales",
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
