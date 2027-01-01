import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import manifest from "../../design/doop-manifest.json";
import { callApp, withAppServer } from "../../test-support/app-server.ts";
import { installOfflineRoutes, loadDoopHtmlFixture } from "./html-fixtures.ts";
import { snapshot, verifyCapture, verifyRuntime } from "./screen-checks.ts";
import { seedScreens, substituteIds } from "./screen-fixtures.ts";
import { evaluateGeometryInvariants, formatViolationSummary } from "./screen-geometry.ts";
import type {
  Action,
  Fixture,
  HtmlFixtureRef,
  ScreenContract,
  ScreenIndex,
  Viewport,
  Violation,
} from "./screen-model.ts";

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
type Result = {
  fixture: string;
  viewport: Viewport;
  theme: Theme;
  componentReferenceFrameId?: string;
  htmlFixture?: { frameId: string; path: string; state: string; route: string; status?: string; theme?: string };
  violations: Violation[];
};
type Suite = { browser: Browser; origin: string; seed: Seeds; screenshots?: string };

async function activate(page: Page, action: Action, suite: Suite) {
  if (action.key) {
    await page.keyboard.press(action.key);
    return true;
  }
  const options = { exact: !action.prefix };
  const byLabel = action.role
    ? page.getByRole(action.role, { name: action.name, ...options })
    : page.getByText(action.name, options);
  const visible = action.selector ? page.locator(action.selector) : byLabel.and(page.locator(":visible"));
  if (action.optional && !(await visible.count())) return false;
  if (action.fill === undefined) await visible.click();
  else await visible.fill(substituteIds(action.fill, suite.seed.ids, (value) => value));
  return true;
}

async function interact(page: Page, action: Action, suite: Suite) {
  if (!(await activate(page, action, suite))) return;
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

async function verifyAction(page: Page, action: Action, suite: Suite): Promise<Violation[]> {
  const violations: Violation[] = [];
  try {
    await interact(page, action, suite);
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

async function verifyObservedGeometry(
  page: Page,
  fixture: Fixture,
  mode: Mode,
  reference: ScreenContract["frames"][number] | undefined,
): Promise<Violation[]> {
  const captured = await snapshot(page);
  const violations = reference
    ? verifyCapture(reference, captured, aliases)
    : [{ check: "reference", path: fixture.route, expected: mode.viewport, actual: null }, ...verifyRuntime(captured)];
  if (fixture.geometry?.length) {
    violations.push(...(await evaluateGeometryInvariants(page, fixture.geometry, mode.viewport)));
  }
  return violations;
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
  const url = fixtureUrl(fixture.route, suite);
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.locator("[data-ui-component]").first().waitFor({ timeout: 15_000 });
  if (fixture.ready) await page.locator(fixture.ready).first().waitFor({ timeout: 15_000 });
  for (const action of fixture.setup ?? []) await interact(page, action, suite);
  if (selectHtmlFixture(fixture, mode)) {
    const actual = new URL(page.url());
    assert.equal(actual.pathname + actual.hash, url.pathname + url.hash, "Unexpected product screenshot route");
  }
  await page.waitForFunction(() => document.fonts.status === "loaded");
  violations.push(...(await verifyObservedGeometry(page, fixture, mode, reference)));
  violations.push(...(await keepScreenshot(page, suite, fixture, mode, "ready")));
  for (const action of fixture.actions ?? []) {
    violations.push(...(await verifyAction(page, action, suite)));
    if (action.waitFor) violations.push(...(await keepScreenshot(page, suite, fixture, mode, action.name)));
  }
  return violations;
}

async function fixtureContext(browser: Browser, suite: Suite, fixture: Fixture, mode: Mode) {
  const context = await browser.newContext({
    viewport: mode.viewport,
    colorScheme: mode.theme,
    locale: "ru-RU",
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

function selectHtmlFixture(fixture: Fixture, mode: Mode): HtmlFixtureRef | undefined {
  const candidates = (fixture.htmlFixtures ?? []).filter(
    (ref) => ref.viewport.width === mode.viewport.width && (!ref.theme || ref.theme === mode.theme),
  );
  return candidates.find((ref) => ref.theme === mode.theme) ?? candidates[0];
}

async function verifyBuildSha(origin: string, expected: string): Promise<string> {
  const health = await fetch(new URL("/health?details=cli", origin), { signal: AbortSignal.timeout(5000) });
  if (!health.ok) throw new Error("Cannot read compiled server build SHA (HTTP " + String(health.status) + ")");
  const { buildSha } = (await health.json()) as { buildSha?: unknown };
  assert.equal(buildSha, expected, "Compiled server build SHA differs from Git HEAD. Run bun run build:compile.");
  return expected;
}

function validateHtmlFixtureBinding(fixture: Fixture, ref: HtmlFixtureRef): Violation[] {
  const violations: Violation[] = [];
  if (ref.state !== fixture.state) {
    violations.push({
      check: "html-fixture",
      path: ref.path,
      expected: { state: fixture.state },
      actual: { state: ref.state },
    });
  }
  if (ref.route !== fixture.route) {
    violations.push({
      check: "html-fixture",
      path: ref.path,
      expected: { route: fixture.route },
      actual: { route: ref.route },
    });
  }
  return violations;
}

function htmlFixtureMeta(ref: HtmlFixtureRef | undefined) {
  if (!ref) return {};
  return {
    htmlFixture: {
      frameId: ref.frameId,
      path: ref.path,
      state: ref.state,
      route: ref.route,
      ...(ref.status ? { status: ref.status } : {}),
      ...(ref.theme ? { theme: ref.theme } : {}),
    },
  };
}

async function renderOfflineHtmlFixture(
  suite: Suite,
  fixture: Fixture,
  mode: Mode,
  ref: HtmlFixtureRef,
  html: string,
): Promise<Violation[]> {
  const context = await suite.browser.newContext({
    viewport: mode.viewport,
    colorScheme: mode.theme,
    locale: "ru-RU",
  });
  try {
    await installOfflineRoutes(context);
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    return await keepScreenshot(page, suite, fixture, mode, `doop-${ref.frameId}`);
  } catch (error) {
    return [
      {
        check: "html-fixture",
        path: ref.path,
        expected: "rendered offline in Chromium",
        actual: error instanceof Error ? error.message : String(error),
      },
    ];
  } finally {
    await context.close();
  }
}

async function verifyHtmlFixture(
  suite: Suite,
  fixture: Fixture,
  mode: Mode,
): Promise<{ ref?: HtmlFixtureRef; violations: Violation[] }> {
  const ref = selectHtmlFixture(fixture, mode);
  if (!ref) return { violations: [] };
  const withFrame = (violations: Violation[]) =>
    violations.map((violation) => ({ ...violation, frameId: ref.frameId }));
  const violations = validateHtmlFixtureBinding(fixture, ref);
  if (violations.length) return { violations: withFrame(violations) };
  try {
    const html = loadDoopHtmlFixture(ref.frameId);
    return { ref, violations: withFrame(await renderOfflineHtmlFixture(suite, fixture, mode, ref, html)) };
  } catch (error) {
    violations.push({
      check: "html-fixture",
      path: ref.path,
      expected: "sanitized offline HTML fixture",
      actual: error instanceof Error ? error.message : String(error),
    });
  }
  return { violations: withFrame(violations) };
}

function referenceFor(contract: ScreenContract, fixture: Fixture, { viewport }: Mode) {
  const candidates = contract.frames.filter(
    (frame) => fixture.frameIds.includes(frame.frameId) && frame.viewport.width === viewport.width,
  );
  // Doop artboards can extend below the browser viewport for scrollable pages.
  const [first] = candidates;
  return (
    candidates.find((frame) => frame.viewport.height === viewport.height) ??
    (candidates.length === 1 && first && first.viewport.height > viewport.height ? first : undefined)
  );
}

async function prepareFixture(fixture: Fixture, suite: Suite) {
  try {
    for (const { operation, input } of fixture.prepare ?? []) {
      const args = substituteIds(JSON.stringify(input), suite.seed.ids, (id) => JSON.stringify(id).slice(1, -1));
      const result = await callApp(suite.origin, ["invoke", operation, args], suite.seed.cookie);
      assert.equal(result.status, 0, `${operation}: ${JSON.stringify(result.output)}`);
    }
  } catch (error) {
    return {
      check: "fixture-setup",
      path: fixture.route,
      expected: "successful preparation",
      actual: error instanceof Error ? error.message : String(error),
    };
  }
  return undefined;
}

async function verifyFixture(suite: Suite, contract: ScreenContract, fixture: Fixture, mode: Mode): Promise<Result> {
  const meta = { fixture: fixture.id, ...mode };
  const reference = referenceFor(contract, fixture, mode);
  const source = reference ? { componentReferenceFrameId: reference.frameId } : {};
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  try {
    context = await fixtureContext(suite.browser, suite, fixture, mode);
    page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(15_000);
    const violations = await observe(page, fixture, mode, suite, reference);
    const htmlResult = await verifyHtmlFixture(suite, fixture, mode);
    return {
      ...meta,
      ...source,
      ...htmlFixtureMeta(htmlResult.ref),
      violations: [...htmlResult.violations, ...violations],
    };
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
        ...(page ? await keepScreenshot(page, suite, fixture, mode, "interaction-error") : []),
      ],
    };
  } finally {
    await context?.close();
  }
}

async function verifyContract(suite: Suite, contract: ScreenContract) {
  const results: Result[] = [];
  for (const fixture of contract.fixtures) {
    const violation = await prepareFixture(fixture, suite);
    for (const viewport of viewports) {
      for (const theme of themes) {
        results.push(
          violation
            ? { fixture: fixture.id, viewport, theme, violations: [violation] }
            : await verifyFixture(suite, contract, fixture, { viewport, theme }),
        );
      }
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

function reportMatrix(screens: { screenId: string; results: Result[] }[], commit: string, summary: boolean): number {
  const unbound = screens.filter((screen) => screen.results.length === 0).map((screen) => screen.screenId);
  const passed =
    unbound.length === 0 && screens.every((screen) => screen.results.every((result) => result.violations.length === 0));
  console.log(JSON.stringify({ passed, commit, unbound, screens }, null, 2));
  if (summary && !passed) {
    const text = formatViolationSummary(screens);
    if (text) console.error(text);
  }
  return passed ? 0 : 1;
}

async function runMatrix(
  launch: () => Promise<Browser>,
  contracts: ScreenContract[],
  screenshots?: string,
  summary = false,
) {
  const pg = process.env.MADARCH_TEST_PG_URL;
  if (!pg) throw new Error("Set MADARCH_TEST_PG_URL to a disposable PostgreSQL database");
  const expectedSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (screenshots) mkdirSync(screenshots, { recursive: true });
  const sourceRoot = mkdtempSync(join(tmpdir(), "doop-screen-"));
  const sourcePath = join(sourceRoot, "example");
  const secondSourcePath = join(sourceRoot, "another");
  mkdirSync(sourcePath);
  mkdirSync(secondSourcePath);
  const { commit, screens } = await withAppServer(
    { MADARCH_PG_URL: pg, MADARCH_SOURCE_LOCAL_ROOTS: [sourceRoot, process.cwd()].join(",") },
    async ({ origin }) => {
      const commit = await verifyBuildSha(origin, expectedSha);
      const seed = await seedScreens(origin, sourcePath);
      seed.ids.set("local-source-path", sourcePath);
      seed.ids.set("second-source-path", secondSourcePath);
      const browser = await launch();
      try {
        const suite = { browser, origin, seed, ...(screenshots ? { screenshots } : {}) };
        const results = [];
        for (const contract of contracts) results.push(await verifyContract(suite, contract));
        return { commit, screens: results };
      } finally {
        await browser.close();
      }
    },
    { compiled: true },
  ).finally(() => {
    rmSync(sourceRoot, { recursive: true, force: true });
  });
  return reportMatrix(screens, commit, summary);
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      chromium: { type: "string" },
      screenshots: { type: "string" },
      screen: { type: "string" },
      contracts: { type: "string", default: "design/doop-spec" },
      summary: { type: "boolean" },
      "self-test": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: bun tools/doop-sync/verify-screens.ts [--screen ID] [--contracts DIR] [--chromium PATH] [--screenshots DIR] [--summary] [--self-test]",
    );
    return 0;
  }
  const executablePath = values.chromium ?? process.env.CHROMIUM_PATH ?? Bun.which("chromium");
  const launch = () => chromium.launch(executablePath ? { executablePath } : {});
  if (!values["self-test"])
    return runMatrix(launch, readContracts(values.contracts, values.screen), values.screenshots, values.summary);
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
