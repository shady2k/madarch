import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { entityId } from "../../packages/entity-runtime/src/identity.ts";
import { withAppServer } from "../../test-support/app-server.ts";
import { seedScreens } from "../../tools/doop-sync/screen-fixtures.ts";
import { findChromium } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const criterion =
  "Когда пользователь открывает длинный критерий приёмки, он видит формулировку целиком и может открыть её основание из карточки.";
const quote = "Нужна полная формулировка критерия и ссылка на её источник.";
const FR = "Основания для ответа ИИ";
const statement =
  "Требование без отдельного названия выводит полную формулировку в теле карточки и сохраняет доступ к её основанию.";
const statementPreview = "Требование без отдельного названия выводит полную формулировку…";
const adrTitle = "Авторизация CLI и MCP";
const snapshots = process.env.MADARCH_OBJECT_SCREENSHOTS;

const journeyTitle = "Путь участника";
const unreadableSource = "statement-0123456789abcdef";
const fixtures = [
  {
    saveId: "root-source",
    fact: { kind: "node", type: "statement" },
    input: { page: "{fr-001}", name: statementPreview, text: statement, order: 0, language: "ru" },
  },
  {
    saveId: "user-journey",
    fact: { kind: "node", type: "user-journey" },
    input: { identifier: "UJ-001", name: journeyTitle, outcome: "Участник входит в пространство." },
  },
  {
    saveId: "fr-002",
    fact: { kind: "node", type: "requirement" },
    input: { identifier: "FR-002", title: null, status: "draft", statement, evidence: { source: "{root-source}" } },
  },
  {
    fact: { kind: "edge", type: "has-statement" },
    input: { fromId: "{fr-002}", toId: "{root-source}" },
  },
  {
    saveId: "adr-0008",
    fact: { kind: "node", type: "adr" },
    input: {
      identifier: "ADR-0008",
      title: adrTitle,
      status: "accepted",
      context: "Политика доступа к операциям.",
      evidence: { source: unreadableSource },
    },
  },
  {
    saveId: "fr-002-statement",
    fact: { kind: "node", type: "statement" },
    input: {
      page: "{fr-002}",
      name: "Формулировка требования",
      fragmentField: "statement",
      fragmentId: "statement",
      order: 0,
      text: statementPreview,
      language: "ru",
    },
  },
  {
    fact: { kind: "edge", type: "has-statement" },
    input: { fromId: "{fr-002}", toId: "{fr-002-statement}" },
  },
  {
    saveId: "fr-003",
    fact: { kind: "node", type: "requirement" },
    input: { identifier: "FR-003", title: "Просмотр критерия", statement: "Карточку можно открыть." },
  },
  {
    saveId: "ac-quote",
    fact: { kind: "node", type: "quote" },
    input: { name: "Цитата для AC-001", author: "Александр", text: quote, captureVia: "chat", reportedBy: "fixture" },
  },
  {
    fact: { kind: "edge", type: "grounded-in" },
    input: { fromId: "{fr-002-statement}", toId: "{ac-quote}", evidence: "quote" },
  },
  {
    saveId: "ac-statement",
    fact: { kind: "node", type: "statement" },
    input: {
      page: await entityId("acceptance-criterion", ["AC-001", null]),
      name: "Формулировка критерия",
      fragmentField: "statement",
      fragmentId: "statement",
      order: 0,
      text: criterion,
      language: "ru",
    },
  },
  {
    saveId: "ac-001",
    fact: { kind: "node", type: "acceptance-criterion" },
    input: {
      identifier: "AC-001",
      statement: criterion,
      evidence: { source: "{ac-statement}" },
      requiredRelations: { verifies: ["{fr-003}"] },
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

const titleRegion = "[data-region='title']";
const heading = `${titleRegion} h1`;
const body = "[data-region='body']";
const properties = "[data-region='properties']";
const diagram = "[data-around-diagram]";
const inspector = "[data-region='fragment-inspector']";

async function openRecord(
  page: Page,
  origin: string,
  kind: string,
  id: string | undefined,
  title: string | RegExp,
  language = "ru",
) {
  assert.ok(id);
  await page.goto(`${origin}/?testLanguage=${language}#object/${kind}/${encodeURIComponent(id)}`);
  await page.locator(heading).waitFor();
  const actual = await page.locator(heading).innerText();
  if (typeof title === "string") assert.equal(actual, title);
  else assert.match(actual, title);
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
  const quoteLink = page.locator(titleRegion).locator("a[href*='doc.quote']");
  await quoteLink.waitFor();
  assert.match(await quoteLink.innerText(), /Александр/);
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
    .getByText(/FR-003|Просмотр критерия/)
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
  await checkType(page, "Требование", "requirement.list");
}

async function checkType(page: Page, label: string, operation: string) {
  const header = page.locator("[data-region='title']");
  const link = header.getByTestId("trail").getByRole("link", { name: label, exact: true });
  assert.equal(await header.getByTestId("entity-action-about-type").count(), 0);
  await link.waitFor();
  const href = await link.getAttribute("href");
  assert.ok(href);
  assert.equal(new URLSearchParams(href.split("?")[1]).get("type"), operation);
  await link.click();
  await page.getByTestId("catalog-type-page").waitFor();
}

async function checkUntitledRequirement(page: Page, origin: string, id: string | undefined, width: number) {
  await openRecord(page, origin, "doc.requirement", id, /^Требование без отдельного названия/);
  const fullStatement = page.locator("[data-body-item='statement']");
  const fullText = fullStatement.getByText(statement, { exact: true });
  await fullText.waitFor();
  await page.locator(titleRegion).getByText("Черновик", { exact: true }).waitFor();
  await snapshot(page, "fr-002", width);
  assert.deepEqual(
    {
      statusInHeader: await page.locator("[data-region='title']").getByText("Черновик", { exact: true }).count(),
      statusInProperties: await page.locator(properties).getByText("Черновик", { exact: true }).count(),
      statementPreviews: await page.locator(body).getByText(statementPreview, { exact: true }).count(),
      typeLinks: await page
        .locator("[data-region='title']")
        .getByRole("link", { name: "Требование", exact: true })
        .count(),
    },
    { statusInHeader: 1, statusInProperties: 0, statementPreviews: 0, typeLinks: 1 },
  );
  await fullText.click();
  await page.locator(inspector).getByText(quote, { exact: true }).waitFor();
  await snapshot(page, "fr-002-evidence", width);
  await checkType(page, "Требование", "requirement.list");
}

async function checkRootEvidence(
  page: Page,
  origin: string,
  ids: ReadonlyMap<string, string>,
  width: number,
  language: "ru" | "en",
) {
  const ru = language === "ru";
  await openRecord(page, origin, "doc.requirement", ids.get("fr-002"), /^Требование без отдельного названия/, language);
  const header = page.locator(titleRegion);
  const link = header.locator("a[href*='doc.statement']");
  await link.waitFor();
  assert.equal(await link.innerText(), ru ? "Основание" : "Evidence");
  assert.equal(await link.getAttribute("href"), `#object/doc.statement/${String(ids.get("root-source"))}`);
  assert.doesNotMatch(await header.innerText(), /Требование без отдельного названия выводит полную формулировку…/);
  await page.locator("[data-body-item='statement']").getByText(statement, { exact: true }).waitFor();
  await snapshot(page, `root-evidence-${language}`, width);
  await link.click();
  const type = header.getByTestId("trail").getByRole("link", { name: ru ? "Утверждение" : "Statement", exact: true });
  await type.waitFor();
  assert.equal(await page.locator(heading).innerText(), statementPreview);
  await snapshot(page, `root-statement-${language}`, width);
}

async function checkOtherSingularTypes(page: Page, origin: string, ids: ReadonlyMap<string, string>, width: number) {
  for (const language of ["ru", "en"] as const) {
    await checkRootEvidence(page, origin, ids, width, language);
    await openRecord(page, origin, "doc.use-case", ids.get("use-case"), "Пригласить участника", language);
    await page
      .locator(titleRegion)
      .getByTestId("trail")
      .getByRole("link", {
        name: language === "ru" ? "Сценарий использования" : "Use case",
        exact: true,
      })
      .waitFor();
    await snapshot(page, `use-case-${language}`, width);
    await openRecord(page, origin, "doc.user-journey", ids.get("user-journey"), journeyTitle, language);
    await page
      .locator(titleRegion)
      .getByTestId("trail")
      .getByRole("link", {
        name: language === "ru" ? "Пользовательский маршрут" : "User journey",
        exact: true,
      })
      .waitFor();
    await snapshot(page, `user-journey-${language}`, width);
  }
}

async function checkAdr(page: Page, origin: string, id: string | undefined, width: number) {
  await openRecord(page, origin, "doc.adr", id, adrTitle);
  await page.getByRole("link", { name: "Архитектурное решение", exact: true }).first().waitFor();
  await snapshot(page, "adr-0008", width);
  assert.doesNotMatch(await page.locator(titleRegion).innerText(), new RegExp(unreadableSource));
  assert.equal(await page.locator(titleRegion).locator("a[href*='doc.statement']").count(), 0);
  await checkType(page, "Архитектурное решение", "adr.list");
  await openRecord(page, origin, "doc.adr", id, adrTitle, "en");
  await checkType(page, "Architecture Decision Record", "adr.list");
}

void test(
  "Displays object type links, keys, statements and evidence on both viewports",
  { timeout: 240_000 },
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
            await context.addInitScript(() => {
              const language = new URLSearchParams(location.search).get("testLanguage");
              if (language) localStorage.setItem("madarch.language", language);
            });
            const page = await context.newPage();
            for (const viewport of [
              { width: 1440, height: 900 },
              { width: 390, height: 844 },
            ]) {
              await page.setViewportSize(viewport);
              await checkOtherSingularTypes(page, origin, ids, viewport.width);
              await checkUntitledRequirement(page, origin, ids.get("fr-002"), viewport.width);
              await checkCriterion(page, origin, ids.get("ac-001"), viewport.width);
              await checkRequirement(page, origin, ids.get("fr-001"), viewport.width);
              await checkAdr(page, origin, ids.get("adr-0008"), viewport.width);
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
