import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import { snapshot, verifyCapture } from "./screen-checks.ts";
import { evaluateGeometryInvariants } from "./screen-geometry.ts";
import type { GeometryInvariant, Reference } from "./screen-model.ts";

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
  [data-region="properties"] { display: grid; grid-template-columns: 1fr; gap: 8px; width: 320px; }
  [data-region="properties"] .prop-row { height: 28px; }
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
          <div class="prop-row">Статус</div>
          <div class="prop-row">Владелец</div>
          <div class="prop-row">Версия</div>
        </div>
      </section>
    </div>
  </main>
</body>
</html>`;

const entityInvariants: GeometryInvariant[] = [
  { kind: "visible", selector: "[data-region='body']", viewports: [1440] },
  { kind: "visible", selector: "[data-region='relations']", label: "relations-rail", viewports: [1440] },
  {
    kind: "position",
    selector: "[data-region='relations']",
    relativeTo: "[data-region='body']",
    relation: "right-of",
    label: "relations-right-of-body",
    viewports: [1440],
  },
  {
    kind: "columns",
    container: "[data-region='properties']",
    item: ".prop-row",
    expected: 1,
    label: "properties-single-column",
    viewports: [1440],
  },
  {
    kind: "order",
    selectors: ["[data-testid='btn-edit']", "[data-testid='btn-delete']"],
    axis: "x",
    label: "toolbar-button-order",
    viewports: [1440],
  },
  {
    kind: "no-overlap",
    selectors: ["[data-region='body']", "[data-region='relations']"],
    label: "body-relations-disjoint",
    viewports: [1440],
  },
  { kind: "no-overflow", label: "document-no-overflow" },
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
    "<style>[data-region='properties'] { grid-template-columns: 1fr 1fr !important; }</style>",
  ],
  [
    "order",
    "swapped-toolbar-buttons",
    "<style>.toolbar { flex-direction: row-reverse !important; justify-content: flex-end !important; }</style>",
  ],
  [
    "overlap",
    "body-overlaps-relations",
    "<style>[data-region='relations'] { margin-left: -120px !important; }</style>",
  ],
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

async function selfTestGeometry(browser: Browser) {
  const viewport = { width: 1440, height: 900 };
  const page = await browser.newPage({ viewport });
  try {
    await page.setContent(entityClean1440);
    assert.deepEqual(await evaluateGeometryInvariants(page, entityInvariants, viewport), []);
    const results = [];
    for (const [check, name, css] of geometryCases) {
      await page.setContent(entityClean1440);
      await page.locator("head").evaluate((node, snippet) => {
        node.insertAdjacentHTML("beforeend", snippet);
      }, css);
      const violations = await evaluateGeometryInvariants(page, entityInvariants, viewport);
      assert.ok(
        violations.some((v) => v.check === check),
        JSON.stringify({ name, check, violations }),
      );
      results.push({ check: `geometry:${name}`, violations });
    }
    return results;
  } finally {
    await page.close();
  }
}

export async function selfTest(browser: Browser) {
  return [...(await selfTestRuntime(browser)), ...(await selfTestGeometry(browser))];
}
