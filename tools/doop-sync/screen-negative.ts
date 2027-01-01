import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Browser } from "playwright-core";
import { snapshot, verifyCapture } from "./screen-checks.ts";
import { evaluateGeometryInvariants } from "./screen-geometry.ts";
import type { GeometryInvariant, Reference, ScreenContract } from "./screen-model.ts";

const clean = `<!doctype html><main id="app">
  <span style="display:contents" data-ui-component="ui.button" data-ui-props='{"label":"Action"}'>
    <button style="position:absolute;left:20px;top:20px;width:100px;height:30px">Action</button>
  </span>
  <span style="display:contents" data-ui-component="ui.badge" data-ui-props='{}'>
    <span style="position:absolute;left:150px;top:20px;width:100px;height:30px">Status</span>
  </span>
</main>`;

const entityClean1440 = `<!doctype html>
<html>
<head>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { width: 1440px; }
  #app { width: 1440px; padding: 16px; display: flex; flex-direction: column; gap: 16px; }
  .toolbar { display: flex; gap: 8px; }
  .layout { display: flex; gap: 24px; align-items: flex-start; }
  [data-region="body"] { width: 960px; min-height: 400px; }
  [data-region="relations"] { width: 320px; min-height: 400px; }
  [data-region="properties"] dl.ui-definition-list { display: grid; grid-template-columns: 1fr; gap: 8px; width: 320px; }
  [data-region="properties"] dl.ui-definition-list > div { height: 28px; }
</style>
</head>
<body>
  <main id="app">
    <div class="toolbar">
      <button data-testid="btn-edit">Изменить</button>
      <button data-testid="btn-delete">Удалить</button>
    </div>
    <div class="layout">
      <section data-region="body">Основное тело</section>
      <section data-region="relations">
        <div data-region="properties">
          <div data-ui-component="ui.record-summary">
            <dl class="ui-definition-list" data-variant="default">
              <div><dt>Статус</dt><dd>Черновик</dd></div>
              <div><dt>Владелец</dt><dd>Команда</dd></div>
              <div><dt>Версия</dt><dd>1</dd></div>
            </dl>
          </div>
        </div>
      </section>
    </div>
  </main>
</body>
</html>`;

function loadEntityRecordGeometry(): GeometryInvariant[] {
  const contract = JSON.parse(readFileSync("design/doop-spec/entity-page.json", "utf8")) as ScreenContract;
  const record = contract.fixtures.find((fixture) => fixture.id === "record");
  assert.ok(record?.geometry?.length, "design/doop-spec/entity-page.json record fixture must define geometry rules");
  return record.geometry;
}

const toolbarOrderRule: GeometryInvariant[] = [
  {
    kind: "order",
    selectors: ["[data-testid='btn-edit']", "[data-testid='btn-delete']"],
    axis: "x",
    label: "toolbar-button-order",
    viewports: [1440],
  },
];

const runtimeCases = [
  ["instance", "<span data-ui-component='ui.button'><button>Extra</button></span>"],
  ["bbox", "<style>#app button {left:26px!important}</style>"],
  ["viewport", "<style>#app button {left:380px!important}</style>"],
  ["overflow", "<style>#app {width:520px!important;height:40px!important}</style>"],
  ["overlap", "<style>#app button {left:140px!important}</style>"],
  ["order", "<style>#app button {left:280px!important}</style>"],
  ["diagram-error", "<span data-diagram-error='1'>diagram error</span>"],
  ["ownership", "<button>Raw HTML button</button>"],
] as const;

const geometryCases = [
  ["visible", "hidden-relations-rail", "<style>[data-region='relations'] { display: none !important; }</style>"],
  ["position", "relations-below-body", "<style>.layout { flex-direction: column !important; }</style>"],
  [
    "columns",
    "properties-two-columns",
    "<style>[data-region='properties'] dl.ui-definition-list { grid-template-columns: 1fr 1fr !important; }</style>",
  ],
  [
    "columns",
    "properties-missing-rows",
    "<style>[data-region='properties'] dl.ui-definition-list > div:nth-child(n+2) { display: none !important; }</style>",
  ],
  ["overlap", "body-overlaps-relations", "<style>[data-region='relations'] { margin-left: -120px !important; }</style>"],
  [
    "overflow",
    "horizontal-overflow-1440",
    "<style>[data-region='body'] { width: 1600px !important; flex-shrink: 0 !important; }</style>",
  ],
] as const;

async function selfTestRuntime(browser: Browser) {
  const viewport = { width: 390, height: 844 };
  const page = await browser.newPage({ viewport });
  try {
    await page.setContent(clean);
    const initial = await snapshot(page);
    const reference: Reference = { frameId: "fixture", revision: "1", viewport, instances: initial.instances };
    const inspect = async () => verifyCapture(reference, await snapshot(page), new Map());
    assert.deepEqual(await inspect(), []);
    const results = [];
    for (const [check, html] of runtimeCases) {
      await page.setContent(clean);
      await page.locator("#app").evaluate((node, snippet) => {
        node.insertAdjacentHTML("beforeend", snippet);
      }, html);
      const violations = await inspect();
      const matched = violations.find((v) => v.check === check);
      assert.ok(matched, JSON.stringify({ check, violations }));
      if (check === "bbox") assert.equal(typeof (matched.actual as { diff?: string } | null)?.diff, "string");
      results.push({ check, violations });
    }
    return results;
  } finally {
    await page.close();
  }
}

async function checkStyleCase(
  page: import("playwright-core").Page,
  rules: readonly GeometryInvariant[],
  viewport: { width: number; height: number },
  expectedCheck: string,
  name: string,
  css: string,
) {
  await page.setContent(entityClean1440);
  await page.locator("head").evaluate((node, snippet) => {
    node.insertAdjacentHTML("beforeend", snippet);
  }, css);
  const violations = await evaluateGeometryInvariants(page, rules, viewport);
  assert.ok(
    violations.some((v) => v.check === expectedCheck),
    JSON.stringify({ name, check: expectedCheck, violations }),
  );
  return { check: `geometry:${name}`, violations };
}

async function selfTestGeometry(browser: Browser) {
  const viewport = { width: 1440, height: 900 };
  const entityInvariants = loadEntityRecordGeometry();
  const page = await browser.newPage({ viewport });
  try {
    await page.setContent(entityClean1440);
    assert.deepEqual(await evaluateGeometryInvariants(page, entityInvariants, viewport), []);
    const results = [];
    for (const [check, name, css] of geometryCases) {
      results.push(await checkStyleCase(page, entityInvariants, viewport, check, name, css));
    }
    results.push(
      await checkStyleCase(
        page,
        toolbarOrderRule,
        viewport,
        "order",
        "swapped-toolbar-buttons",
        "<style>.toolbar { flex-direction: row-reverse !important; justify-content: flex-end !important; }</style>",
      ),
    );
    return results;
  } finally {
    await page.close();
  }
}

export async function selfTest(browser: Browser) {
  return [...(await selfTestRuntime(browser)), ...(await selfTestGeometry(browser))];
}
