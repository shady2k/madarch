import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { withAppServer } from "../../test-support/app-server.ts";
import { seedScreens } from "../../tools/doop-sync/screen-fixtures.ts";
import { findChromium } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const criterion =
  "Когда пользователь открывает длинный критерий приёмки, он видит формулировку целиком и может открыть её основание из карточки.";
const quote = "Нужна полная формулировка критерия и ссылка на её источник.";
const FR = "Основания для ответа ИИ";
const snapshots = process.env.MADARCH_OBJECT_SCREENSHOTS;

const fixtures = [
  {
    saveId: "fr-002",
    fact: { kind: "node", type: "requirement" },
    input: { identifier: "FR-002", name: "Просмотр критерия", statement: "Карточку можно открыть." },
  },
  {
    saveId: "ac-001",
    fact: { kind: "node", type: "acceptance-criterion" },
    input: { identifier: "AC-001", statement: criterion, requiredRelations: { verifies: ["{fr-002}"] } },
  },
  {
    saveId: "ac-quote",
    fact: { kind: "node", type: "quote" },
    input: { name: "Цитата для AC-001", author: "Александр", text: quote, captureVia: "chat", reportedBy: "fixture" },
  },
  {
    saveId: "ac-statement",
    fact: { kind: "node", type: "statement" },
    input: {
      page: "{ac-001}",
      name: "Формулировка критерия",
      fragmentField: "statement",
      fragmentId: "statement",
      order: 0,
      text: criterion,
      language: "ru",
    },
  },
  {
    fact: { kind: "edge", type: "has-statement" },
    input: { fromId: "{ac-001}", toId: "{ac-statement}" },
  },
  {
    fact: { kind: "edge", type: "grounded-in" },
    input: { fromId: "{ac-statement}", toId: "{ac-quote}", evidence: "quote" },
  },
];

const heading = "[data-region='title'] h1";
const body = "[data-region='body']";
const properties = "[data-region='properties']";
const diagram = "[data-around-diagram]";
const inspector = "[data-region='fragment-inspector']";

async function openRecord(page: Page, origin: string, kind: string, id: string | undefined, title: string) {
  assert.ok(id);
  await page.goto(`${origin}/?testLanguage=ru#object/${kind}/${encodeURIComponent(id)}`);
  await page.locator(heading).waitFor();
  assert.equal(await page.locator(heading).innerText(), title);
  assert.equal(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), true);
}

async function assertHeadingLayout(page: Page, width: number) {
  const h1 = await page.locator(heading).boundingBox();
  const key = await page.locator("[data-region='title'] .ui-copy-key").boundingBox();
  assert.ok(h1 && key);
  if (width === 390) {
    assert.ok(key.y + key.height <= h1.y, "the key sits above the heading");
  } else {
    assert.ok(key.x + key.width <= h1.x, "the key sits beside the heading");
    assert.ok(Math.abs(key.y - h1.y) <= 1, "the key aligns with the top of the heading");
  }
  assert.ok(h1.x + h1.width <= width, "the heading fits in the viewport");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
}

async function snapshot(page: Page, name: string, width: number) {
  if (snapshots) await page.screenshot({ path: join(snapshots, `${name}-${String(width)}.png`), fullPage: true });
}

async function checkCriterion(page: Page, origin: string, id: string | undefined, width: number) {
  await openRecord(page, origin, "istqb.acceptance-criterion", id, criterion);
  const evidence = page.locator(body).getByRole("button", { name: "Основание", exact: true });
  await evidence.waitFor();
  assert.equal(await page.locator(body).getByText(criterion, { exact: true }).count(), 0);
  assert.equal(await page.locator(properties).count(), 0);
  await assertHeadingLayout(page, width);
  await page.getByTestId("copy-key-AC-001").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "AC-001");
  const map = page.locator(diagram);
  await map.getByText("Проверяет", { exact: true }).first().waitFor();
  await map
    .getByText(/FR-002|Просмотр критерия/)
    .first()
    .waitFor();
  assert.equal(await map.getByText(/Формулировка критерия/).count(), 0);
  await snapshot(page, "ac-001", width);
  await evidence.click();
  await page.locator(inspector).getByText(quote, { exact: true }).waitFor();
  await snapshot(page, "ac-001-evidence", width);
}

async function checkRequirement(page: Page, origin: string, id: string | undefined, width: number) {
  await openRecord(page, origin, "doc.requirement", id, FR);
  await page
    .locator("[data-body-item='statement']")
    .getByText(/Каждое слово, предложение и блок/)
    .waitFor();
  const props = page.locator(properties);
  assert.match(await props.innerText(), /Требование/);
  assert.doesNotMatch(await props.innerText(), /FR-001/);
  assert.equal(await page.locator(diagram).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Граф", exact: true }).count(), 0);
  await assertHeadingLayout(page, width);
  await snapshot(page, "requirement", width);
}

void test(
  "ALX-5863 displays title, keys, evidence and domain relations on both viewports",
  { timeout: 90_000 },
  async () => {
    const source = mkdtempSync(join(tmpdir(), "alx-5863-source-"));
    try {
      await withAppServer(
        { MADARCH_PG_URL: PG_URL, MADARCH_SOURCE_LOCAL_ROOTS: source },
        async ({ origin }) => {
          const { ids, cookie } = await seedScreens(origin, source, fixtures);
          const browser = await chromium.launch({ executablePath: findChromium() });
          try {
            const context = await browser.newContext({ colorScheme: "dark", locale: "ru-RU" });
            const [name, ...parts] = cookie.split("=");
            assert.ok(name && parts.length);
            await context.addCookies([{ name, value: parts.join("="), url: origin }]);
            await context.grantPermissions(["clipboard-read", "clipboard-write"]);
            const page = await context.newPage();
            for (const viewport of [
              { width: 1440, height: 900 },
              { width: 390, height: 844 },
            ]) {
              await page.setViewportSize(viewport);
              await checkCriterion(page, origin, ids.get("ac-001"), viewport.width);
              await checkRequirement(page, origin, ids.get("fr-001"), viewport.width);
            }
          } finally {
            await browser.close();
          }
        },
        { compiled: process.env.MADARCH_OBJECT_COMPILED === "1" },
      );
    } finally {
      rmSync(source, { force: true, recursive: true });
    }
  },
);
