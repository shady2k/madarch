import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

type MemoryServer = Awaited<ReturnType<typeof startMemoryWebServer>>;
const TEMPLATE_TRIGGER = '[data-testid="onboarding-template"]';
const SOURCE_TRIGGER = '[data-testid="onboarding-source-type"]';
const SOURCE_LOCATION = '[data-testid="onboarding-source-location"]';
const LANGUAGE = '[data-testid="onboarding-content-language"]';

async function clickText(page: CdpPage, text: string): Promise<void> {
  const clicked = await page.evalJs<boolean>(`(() => {
    const el = [...document.querySelectorAll("button, a")].find((node) => node.textContent?.trim() === ${JSON.stringify(text)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  assert.equal(clicked, true, `missing button ${text}`);
}

async function setRuLanguage(page: CdpPage, url: string): Promise<void> {
  await page.navigate(url);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  await page.evalJs('localStorage.setItem("madarch.language", "ru")');
  await page.navigate(url);
  await page.waitFor(`document.querySelectorAll(${JSON.stringify(LANGUAGE)}).length === 2`);
}

async function submitTemplate(page: CdpPage): Promise<void> {
  await page.evalJs(`document.querySelector(${JSON.stringify(TEMPLATE_TRIGGER)}).focus()`);
  await page.pressKey("Enter");
  await page.waitFor(`Boolean(document.querySelector('[data-testid="onboarding-template-product-management"]'))`);
  await page.evalJs(`document.querySelector('[data-testid="onboarding-template-product-management"]').click()`);
  await page.waitFor(
    `document.querySelector(${JSON.stringify(TEMPLATE_TRIGGER)}).getAttribute("aria-label").includes("Система управления продуктом")`,
  );
  await page.evalJs(
    `document.querySelectorAll(${JSON.stringify(LANGUAGE)})[0].closest("form").querySelector('[type="submit"]').click()`,
  );
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(SOURCE_TRIGGER)}))`);
}

async function setInput(page: CdpPage, selector: string, value: string): Promise<void> {
  await page.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Missing input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}

async function headingText(page: CdpPage): Promise<string> {
  return page.evalJs<string>(`document.querySelector("main h1")?.textContent ?? ""`);
}

async function expectFits(page: CdpPage, width: number, rootSelector = ".ui-onboarding-view"): Promise<void> {
  await page.setViewport(width, 900);
  const metrics = await page.evalJs<{ fits: boolean; overflow: boolean; details: string }>(`(() => {
    const root = document.querySelector(${JSON.stringify(rootSelector)});
    const bounds = root?.getBoundingClientRect();
    const controls = [...document.querySelectorAll(${JSON.stringify(rootSelector)} + " input, " + ${JSON.stringify(rootSelector)} + " button, " + ${JSON.stringify(rootSelector)} + " a")];
    const outside = controls.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1);
    });
    return {
      fits: Boolean(bounds) && bounds.left >= -1 && bounds.right <= innerWidth + 1,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      details: outside.map((el) => (el.textContent || el.getAttribute("aria-label") || el.tagName).trim()).join(" | "),
    };
  })()`);
  assert.equal(metrics.fits, true, `root fits at ${String(width)}px`);
  assert.equal(metrics.overflow, false, `no horizontal overflow at ${String(width)}px`);
  assert.equal(metrics.details, "", `controls fit at ${String(width)}px: ${metrics.details}`);
}

async function selectLocalFolder(page: CdpPage): Promise<void> {
  await page.evalJs(`document.querySelector(${JSON.stringify(SOURCE_TRIGGER)}).focus()`);
  await page.pressKey("Enter");
  await page.waitFor(`Boolean(document.querySelector("[role='menu'] [role='menuitemradio']"))`);
  await page.evalJs(
    `([...document.querySelectorAll("[role='menu'] [role='menuitemradio']")].find((node) => /Локальная папка/.test(node.textContent || ""))).click()`,
  );
  await page.waitFor(
    `document.querySelector(${JSON.stringify(SOURCE_TRIGGER)})?.getAttribute("aria-label")?.includes("Локальная папка") === true`,
  );
}

async function connectSource(page: CdpPage, server: MemoryServer, folder: string): Promise<void> {
  await setRuLanguage(page, server.url);
  await submitTemplate(page);
  assert.equal(await page.evalJs<string>(`location.hash`), "#onboarding");
  assert.match(await headingText(page), /Подключить источник/);
  await selectLocalFolder(page);
  for (const width of [1440, 390]) await expectFits(page, width);
  await page.setViewport(1440, 900);
  await setInput(page, SOURCE_LOCATION, folder);
  await page.waitFor(`!document.querySelector('form button[type="submit"]').disabled`);
  await page.evalJs(`document.querySelector('form button[type="submit"]').click()`);
  await page.waitFor(
    `[...document.querySelectorAll("button, a")].some((el) => el.textContent?.trim() === "Заполнить сейчас")`,
  );
  assert.match(await headingText(page), /Источник подключён/);
  for (const width of [1440, 390]) await expectFits(page, width);
  const listed = await server.invoke("connections.list", {});
  const items = listed.items as readonly { displayName?: string }[];
  assert.equal(items.length, 1);
  assert.equal(items[0]?.displayName, path.basename(folder));
}

async function finishLater(page: CdpPage): Promise<void> {
  await page.setViewport(390, 900);
  await clickText(page, "Сделать позже");
  await page.waitFor(`Boolean(document.querySelector("main ol"))`);
  assert.equal(await page.evalJs<string>(`location.hash`), "");
  assert.match(await page.evalJs<string>(`document.querySelector("main")?.textContent ?? ""`), /Что делать дальше/);
  const actions = await page.evalJs<string[]>(
    `[...document.querySelectorAll("main a")].map((link) => (link.textContent || "").trim())`,
  );
  assert.ok(actions.includes("Создать запись"));
  assert.ok(actions.includes("Подключить источник"));
  assert.equal(await page.evalJs(`Boolean(document.querySelector('main a[href="#sources/connect"]'))`), true);
}

async function checkEmptyHome(page: CdpPage, server: MemoryServer): Promise<void> {
  await setRuLanguage(page, server.url);
  await page.evalJs(
    `document.querySelectorAll(${JSON.stringify(LANGUAGE)})[1].closest("form").querySelector('[type="submit"]').click()`,
  );
  await page.waitFor(`Boolean(document.querySelector("main ol"))`);
  assert.equal(await page.evalJs<string>(`location.hash`), "");
  assert.equal(await page.evalJs(`Boolean(document.querySelector(${JSON.stringify(SOURCE_TRIGGER)}))`), false);
  const { workspace } = await server.invoke("workspace.current", {});
  assert.equal(Reflect.get(workspace as object, "template"), undefined);
  for (const width of [1440, 390]) await expectFits(page, width, "main");
  await page.setViewport(1440, 900);
  await page.evalJs('localStorage.setItem("madarch.language", "en")');
  await page.navigate(server.url);
  await page.waitFor(`Boolean(document.querySelector("main ol"))`);
  assert.match(await page.evalJs<string>(`document.querySelector("main")?.textContent ?? ""`), /What to do next/);
  const labels = await page.evalJs<string[]>(
    `[...document.querySelectorAll("main a")].map((link) => (link.textContent || "").trim())`,
  );
  assert.ok(labels.includes("Create a record"));
  assert.ok(labels.includes("Connect source"));
}

void test(
  "template onboarding connects a source, offers fill-or-later, and fits desktop/mobile",
  { timeout: 90_000 },
  async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-onboarding-source-"));
    fs.writeFileSync(path.join(folder, "README.md"), "# Demo\n", "utf8");
    const server = await startMemoryWebServer({ MADARCH_SOURCE_LOCAL_ROOTS: folder });
    try {
      const page = await launchCdpPage();
      try {
        await connectSource(page, server, folder);
        await finishLater(page);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
      fs.rmSync(folder, { recursive: true, force: true });
    }
  },
);

void test(
  "empty workspace from scratch skips the source step and keeps the short home guide",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      const page = await launchCdpPage();
      try {
        await checkEmptyHome(page, server);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
