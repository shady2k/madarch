import assert from "node:assert/strict";
import { join } from "node:path";
import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { graphOperationsClient } from "../../packages/contracts/graph/src/operations.ts";
import type { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";

type TrackerPage = Awaited<ReturnType<typeof launchCdpPage>>;

export async function openTracker(page: TrackerPage, url: string) {
  await page.navigate(`${url}/health`);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  assert.equal(
    await page.evalJs(
      `fetch("/api/auth/local", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"}).then(r => r.status)`,
    ),
    204,
  );
  await page.evalJs(
    `localStorage.setItem("madarch.language", "ru"); localStorage.setItem("madarch.color-theme", "dark")`,
  );
  await page.navigate(url);
  await page.waitFor(
    `document.documentElement?.lang === "ru" && document.documentElement.dataset.theme === "dark" &&
    Boolean(document.querySelector("main .ui-home-view"))`,
    20_000,
  );
}

export async function checkTrackerHome(page: TrackerPage, fixture: string) {
  await page.waitFor(`document.querySelector("main .ui-home-view")?.innerText.includes(${JSON.stringify(fixture)})`);
}

export const trackerViewports = [
  [1440, 900],
  [390, 844],
] as const;

export async function trackerScreenshot(page: TrackerPage, name: string, width: number) {
  const dir = process.env.MADARCH_TEST_SCREENSHOTS;
  if (!dir) return;
  const sha = process.env.MADARCH_TEST_BUILD_SHA?.slice(0, 7);
  if (sha) assert.equal(await page.evalJs(`document.querySelector("[data-build-sha]")?.dataset.buildSha`), sha);
  await page.evalJs(
    `document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`,
  );
  await page.screenshot(join(dir, `tracker-${name}-${String(width)}.png`));
}

async function checkTrackerNavigation(page: TrackerPage, width: number) {
  const mobile = width === 390;
  const menu = 'document.querySelector("[data-testid=phone-menu]")';
  if (mobile) await page.evalJs(`${menu}.click()`);
  const nav = mobile ? '[role="dialog"] nav' : "aside#app-nav nav";
  const links = `[...document.querySelectorAll(${JSON.stringify(`${nav} a`)})].filter(a => a.getClientRects().length > 0)`;
  await page.waitFor(`${links}.some(a => a.textContent.includes("Дефекты"))`);
  assert.equal(await page.evalJs(`${links}.some(a => a.textContent.includes("Требования"))`), false);
  await trackerScreenshot(page, "navigation", width);
  await page.evalJs(`${links}.find(a => a.textContent.includes("Дефекты")).click()`);
  await page.waitFor(
    `document.querySelector("main")?.innerText.includes("Дефект для проверки навигации") && !document.querySelector("main .ui-home-view")`,
  );
}

export async function checkTrackerPages(page: TrackerPage) {
  for (const [width, height] of trackerViewports) {
    await page.setViewport(width, height);
    await page.evalJs(`location.hash = ""; void 0`);
    await checkTrackerHome(page, "Дефект для проверки навигации");
    await trackerScreenshot(page, "home", width);
    await checkTrackerNavigation(page, width);
    await page.evalJs(`location.hash = "#catalog"; void 0`);
    await page.waitFor(`Boolean(document.querySelector("[data-testid=catalog-row-defect]"))`);
    await trackerScreenshot(page, "catalog", width);
    await page.evalJs(`location.hash = "#settings?section=space"; void 0`);
    await page.waitFor(`(() => {
      const main = document.querySelector("main");
      return main?.innerText.includes("Трекер") && main.innerText.includes("Язык контента") &&
        main.innerText.includes("Часовой пояс пространства") &&
        [...main.querySelectorAll("input")].some(input => input.value === "Europe/Moscow" && input.getClientRects().length > 0);
    })()`);
    await trackerScreenshot(page, "settings", width);
    await page.evalJs(`location.hash = "#automations"; void 0`);
    await page.waitFor(`Boolean(document.querySelector('header a[href$="/fill-from-sources/run"]')) &&
      document.querySelector("main")?.innerText.includes("Заполнение из источников")`);
    await trackerScreenshot(page, "automations", width);
  }
}

export async function checkTrackerOnboarding(page: TrackerPage, source: string) {
  await page.evalJs(`location.hash = "#onboarding"`);
  const input = `document.querySelector("[data-testid=onboarding-source-location]")`;
  const folder = `[...document.querySelectorAll("main label, main [role=radio]")].find(el => el.textContent.trim() === "Локальная папка")`;
  await page.waitFor(`Boolean(${input}) && Boolean(${folder})`);
  await page.evalJs(`(${folder}).click()`);
  await page.evalJs(
    `(() => { const input = ${input}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(source)}); input.dispatchEvent(new Event("input", { bubbles: true })); })()`,
  );
  await page.evalJs(`(${input}).closest("form").querySelector("button[type=submit]").click()`);
  const fillNow = `[...document.querySelectorAll("main button")].find(el => el.textContent.trim() === "Заполнить сейчас")`;
  await page.waitFor(`Boolean((${fillNow}) && !(${fillNow}).disabled)`);
  if (process.env.MADARCH_TEST_SCREENSHOTS)
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewport(width, height);
      await page.screenshot(join(process.env.MADARCH_TEST_SCREENSHOTS, `connected-${String(width)}.png`));
    }
  await page.evalJs(`(${fillNow}).click()`);
  await page.waitFor(
    `location.hash.includes("/fill-from-sources/run?") && Boolean(document.querySelector("main form"))`,
  );
}

export async function createTrackerDefect(
  server: Awaited<ReturnType<typeof startBrowserServer>>,
  key: string,
  name: string,
) {
  const graph = graphOperationsClient({
    invoke: (operation, input) => server.invoke(operation, graphRow.parse(input)),
  });
  const result = await graph.write({
    key,
    writes: [{ type: "defect", action: "create", input: { name, status: "open" } }],
  });
  assert.equal(result.outcome, "committed", JSON.stringify(result));
  assert.equal(result.written, true, JSON.stringify(result));
}
