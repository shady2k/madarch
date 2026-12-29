import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "playwright-core";
import manifest from "../../design/doop-manifest.json";
import { withAppServer } from "../../test-support/app-server.ts";
import { snapshot, verifyCapture, verifyRuntime } from "./screen-checks.ts";
import { seedScreens, substituteIds } from "./screen-fixtures.ts";
import type { Action, Fixture, ScreenContract, ScreenIndex, Viewport, Violation } from "./screen-model.ts";

const viewports = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const themes = ["light", "dark"] as const;
const aliases = new Map(
  manifest.components.flatMap((item) =>
    item.doopComponentId ? [[item.doopComponentId, `ui.${item.plugin}`] as const] : [],
  ),
);
type Seeds = Awaited<ReturnType<typeof seedScreens>>;
type Theme = (typeof themes)[number];
type Mode = { viewport: Viewport; theme: Theme };
type Result = { fixture: string; viewport: Viewport; theme: Theme; frameId?: string; violations: Violation[] };
type Suite = { launch: () => Promise<Browser>; origin: string; seed: Seeds; screenshots?: string };

async function click(page: Page, action: Action) {
  const byLabel = action.role
    ? page.getByRole(action.role, { name: action.name, exact: !action.prefix })
    : page.getByText(action.name, { exact: !action.prefix });
  const locator = action.selector ? page.locator(action.selector) : byLabel;
  const visible = locator.and(page.locator(":visible"));
  if (action.optional && !(await visible.count())) return;
  await visible.click();
  if (action.waitFor) {
    const scope = action.withinFrame ? page.frameLocator(action.withinFrame) : page;
    await scope.locator(action.waitFor).first().waitFor();
  }
}
function fixtureUrl(route: string, suite: Suite): URL {
  const substituted = substituteIds(route, suite.seed.ids, encodeURIComponent);
  const url = new URL(substituted, suite.origin);
  if (url.origin !== suite.origin) throw new Error("Screen route must stay on the compiled fixture server");
  url.searchParams.set("testLanguage", "ru");
  url.searchParams.set("doop-screen", "1");
  return url;
}

async function verifyAction(page: Page, action: Action): Promise<Violation[]> {
  const violations: Violation[] = [];
  try {
    await click(page, action);
  } catch (error) {
    violations.push({
      check: "interaction",
      path: action.name,
      expected: action.waitFor ?? "activation",
      actual: error instanceof Error ? error.message : String(error),
    });
  }
  const { errors } = await snapshot(page);
  for (const actual of errors) violations.push({ check: "diagram-error", path: action.name, expected: [], actual });
  return violations;
}

async function keepScreenshot(
  page: Page,
  suite: Suite,
  fixture: Fixture,
  mode: Mode,
  state: string,
): Promise<Violation[]> {
  if (!suite.screenshots) return [];
  const safe = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_");
  const name = `${safe(fixture.id)}-${String(mode.viewport.width)}-${mode.theme}-${safe(state)}.png`;
  try {
    await page.screenshot({ path: join(suite.screenshots, name), timeout: 5000 });
    return [];
  } catch (error) {
    return [
      {
        check: "screenshot",
        path: name,
        expected: "captured viewport",
        actual: error instanceof Error ? error.message : String(error),
      },
    ];
  }
}

async function observe(
  page: Page,
  fixture: Fixture,
  mode: Mode,
  suite: Suite,
  reference: ScreenContract["frames"][number] | undefined,
) {
  const violations: Violation[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error")
      violations.push({ check: "console-error", path: msg.location().url, expected: [], actual: msg.text() });
  });
  page.on("pageerror", (error) => {
    violations.push({ check: "page-error", path: fixture.route, expected: [], actual: error.message });
  });
  await page.goto(fixtureUrl(fixture.route, suite).href, { waitUntil: "domcontentloaded" });
  await page.locator("[data-ui-component]").first().waitFor({ timeout: 15_000 });
  if (fixture.ready) await page.locator(fixture.ready).first().waitFor({ timeout: 15_000 });
  for (const action of fixture.setup ?? []) await click(page, action);
  await page.waitForFunction(() => document.fonts.status === "loaded");
  const captured = await snapshot(page);
  if (reference) violations.push(...verifyCapture(reference, captured, aliases));
  else
    violations.push(
      { check: "reference", path: fixture.route, expected: mode.viewport, actual: null },
      ...verifyRuntime(captured),
    );
  violations.push(...(await keepScreenshot(page, suite, fixture, mode, "ready")));
  for (const action of fixture.actions ?? []) {
    violations.push(...(await verifyAction(page, action)));
    if (action.waitFor) violations.push(...(await keepScreenshot(page, suite, fixture, mode, action.name)));
  }
  return violations;
}

async function fixtureContext(browser: Browser, suite: Suite, fixture: Fixture, mode: Mode) {
  const context = await browser.newContext({
    viewport: mode.viewport,
    colorScheme: mode.theme,
    locale: "ru-RU",
    serviceWorkers: "block",
  });
  try {
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === suite.origin ? route.continue() : route.abort(),
    );
    if (!fixture.anonymous) {
      const [name, ...value] = suite.seed.cookie.split("=");
      assert.ok(name && value.length);
      await context.addCookies([{ name, value: value.join("="), url: suite.origin }]);
    }
    return context;
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function verifyFixture(suite: Suite, contract: ScreenContract, fixture: Fixture, mode: Mode): Promise<Result> {
  const meta = { fixture: fixture.id, ...mode };
  const reference = contract.frames.find(
    (frame) =>
      fixture.frameIds.includes(frame.frameId) &&
      frame.viewport.width === mode.viewport.width &&
      frame.viewport.height === mode.viewport.height,
  );
  const source = reference ? { frameId: reference.frameId } : {};
  const browser = await suite.launch();
  try {
    const context = await fixtureContext(browser, suite, fixture, mode);
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const violations = await observe(page, fixture, mode, suite, reference);
    return { ...meta, ...source, violations };
  } catch (error) {
    return {
      ...meta,
      ...source,
      violations: [
        {
          check: "interaction",
          path: fixture.route,
          expected: "successful scenario",
          actual: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  } finally {
    await browser.close();
  }
}

async function verifyContract(suite: Suite, contract: ScreenContract) {
  const results: Result[] = [];
  for (const fixture of contract.fixtures) {
    for (const viewport of viewports) {
      for (const theme of themes) results.push(await verifyFixture(suite, contract, fixture, { viewport, theme }));
    }
  }
  return { screenId: contract.screenId, results };
}

function readContracts(dir: string, requested: string | undefined): ScreenContract[] {
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as ScreenIndex;
  const ids = requested ? [requested] : Object.keys(index);
  return ids.map((id) => {
    if (!/^[A-Za-z0-9_-]+$/.test(id) || !Object.hasOwn(index, id)) throw new Error(`Unknown screen ID ${id}`);
    return JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")) as ScreenContract;
  });
}

async function runMatrix(launch: Suite["launch"], contracts: ScreenContract[], screenshots?: string) {
  const pg = process.env.MADARCH_TEST_PG_URL;
  if (!pg) throw new Error("Set MADARCH_TEST_PG_URL to a disposable PostgreSQL database");
  if (screenshots) mkdirSync(screenshots, { recursive: true });
  const screens = await withAppServer(
    { MADARCH_PG_URL: pg },
    async ({ origin }) => {
      const seed = await seedScreens(origin);
      const suite = { launch, origin, seed, ...(screenshots ? { screenshots } : {}) };
      const results = [];
      for (const contract of contracts) results.push(await verifyContract(suite, contract));
      return results;
    },
    { compiled: true },
  );
  const unbound = screens.filter((screen) => screen.results.length === 0).map((screen) => screen.screenId);
  const passed =
    unbound.length === 0 && screens.every((screen) => screen.results.every((result) => result.violations.length === 0));
  console.log(JSON.stringify({ passed, unbound, screens }, null, 2));
  return passed ? 0 : 1;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      chromium: { type: "string" },
      screenshots: { type: "string" },
      screen: { type: "string" },
      contracts: { type: "string", default: "design/doop-spec" },
      "self-test": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: bun tools/doop-sync/verify-screens.ts [--screen ID] [--contracts DIR] [--chromium PATH] [--screenshots DIR] [--self-test]",
    );
    return 0;
  }
  const executablePath = values.chromium ?? process.env.CHROMIUM_PATH ?? Bun.which("chromium");
  const launch = () => chromium.launch(executablePath ? { executablePath } : {});
  if (!values["self-test"])
    return runMatrix(launch, readContracts(values.contracts, values.screen), values.screenshots);
  const browser = await launch();
  try {
    const { selfTest } = await import("./screen-negative.ts");
    console.log(JSON.stringify({ passed: true, results: await selfTest(browser) }, null, 2));
    return 0;
  } finally {
    await browser.close();
  }
}
try {
  process.exitCode = await main();
} catch (error) {
  console.log(JSON.stringify({ passed: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
}
