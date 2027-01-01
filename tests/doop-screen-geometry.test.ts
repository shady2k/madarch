import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyCapture, verifyRuntime } from "../tools/doop-sync/screen-checks.ts";
import {
  boxDelta,
  formatBoxDiff,
  formatViolationSummary,
  inferColumnCount,
  inferDirection,
  verifyReferenceGeometry,
} from "../tools/doop-sync/screen-geometry.ts";
import { geometryInvariantSchema, routesSchema } from "../tools/doop-sync/screen-model.ts";
import type { Instance, Reference, Route, ScreenContract } from "../tools/doop-sync/screen-model.ts";

function makeInstance(componentId: string, slot: string, x: number, y: number, w: number, h: number): Instance {
  return { componentId, slot, props: {}, bbox: { x, y, w, h }, children: [] };
}

void test("boxDelta and formatBoxDiff produce readable signed coordinate deltas", () => {
  const delta = boxDelta({ x: 100, y: 50, w: 300, h: 400 }, { x: 124, y: 40, w: 280, h: 400 });
  assert.deepEqual(delta, { dx: 24, dy: -10, dw: -20, dh: 0 });
  assert.equal(
    formatBoxDiff({ x: 100, y: 50, w: 300, h: 400 }, { x: 124, y: 40, w: 280, h: 400 }),
    "dx=+24 dy=-10 dw=-20 dh=+0",
  );
  assert.match(formatBoxDiff({ x: 0, y: 0, w: 10, h: 10 }, null), /actual null/);
});

void test("inferColumnCount and inferDirection classify rows, single columns and multi-column grids", () => {
  const singleColumn = [
    { x: 20, y: 10, w: 280, h: 30 },
    { x: 22, y: 50, w: 280, h: 30 },
    { x: 20, y: 90, w: 280, h: 30 },
  ];
  assert.equal(inferColumnCount(singleColumn), 1);
  assert.equal(inferDirection(singleColumn), "column");

  const twoColumns = [
    { x: 20, y: 10, w: 140, h: 30 },
    { x: 180, y: 10, w: 140, h: 30 },
    { x: 20, y: 50, w: 140, h: 30 },
    { x: 180, y: 50, w: 140, h: 30 },
  ];
  assert.equal(inferColumnCount(twoColumns), 2);
  assert.equal(inferDirection(twoColumns), "mixed");

  const row = [
    { x: 20, y: 10, w: 80, h: 30 },
    { x: 120, y: 12, w: 80, h: 30 },
    { x: 220, y: 10, w: 80, h: 30 },
  ];
  assert.equal(inferColumnCount(row), 3);
  assert.equal(inferDirection(row), "row");
});

void test("verifyReferenceGeometry catches columns mismatch, swapped button order and collapsed side rail", () => {
  const refProps = [
    makeInstance("ui.row", "items", 20, 10, 260, 30),
    makeInstance("ui.row", "items", 20, 50, 260, 30),
    makeInstance("ui.row", "items", 20, 90, 260, 30),
  ];
  const liveTwoCols = [
    makeInstance("ui.row", "items", 20, 10, 120, 30),
    makeInstance("ui.row", "items", 160, 10, 120, 30),
    makeInstance("ui.row", "items", 20, 50, 120, 30),
  ];
  const colViolations = verifyReferenceGeometry(refProps, liveTwoCols, "/properties/items");
  assert.ok(colViolations.some((v) => v.check === "columns"));

  const refToolbar = [
    makeInstance("ui.button", "actions", 20, 10, 80, 32),
    makeInstance("ui.button", "actions", 120, 10, 80, 32),
  ];
  const liveSwapped = [
    makeInstance("ui.button", "actions", 120, 10, 80, 32),
    makeInstance("ui.button", "actions", 20, 10, 80, 32),
  ];
  const orderViolations = verifyReferenceGeometry(refToolbar, liveSwapped, "/toolbar/actions");
  assert.ok(orderViolations.some((v) => v.check === "order"));

  const refRegions = [
    makeInstance("ui.section", "main", 20, 20, 900, 500),
    makeInstance("ui.section", "main", 944, 20, 320, 500),
  ];
  const liveStacked = [
    makeInstance("ui.section", "main", 20, 20, 900, 500),
    makeInstance("ui.section", "main", 20, 540, 900, 300),
  ];
  const posViolations = verifyReferenceGeometry(refRegions, liveStacked, "/page/main");
  assert.ok(posViolations.some((v) => v.check === "position"));
});

void test("verifyRuntime detects document horizontal overflow and verifyCapture reports bbox diff", () => {
  const overflow = verifyRuntime({ width: 390, scrollWidth: 480, unowned: [], errors: [], instances: [] });
  assert.equal(overflow.length, 1);
  assert.equal(overflow[0]?.check, "overflow");

  const ref: Reference = {
    frameId: "f1",
    revision: "r1",
    viewport: { width: 1440, height: 900 },
    instances: [makeInstance("ui.button", "root", 20, 20, 100, 32)],
  };
  const live = {
    width: 1440,
    scrollWidth: 1440,
    unowned: [],
    errors: [],
    instances: [makeInstance("ui.button", "root", 44, 20, 100, 32)],
  };
  const violations = verifyCapture(ref, live, new Map());
  const bbox = violations.find((v) => v.check === "bbox");
  assert.ok(bbox);
  assert.equal((bbox.actual as { diff?: string }).diff, "dx=+24 dy=+0 dw=+0 dh=+0");

  const summary = formatViolationSummary([
    { screenId: "entity-page", results: [{ fixture: "record", viewport: ref.viewport, theme: "dark", violations }] },
  ]);
  assert.match(summary, /FAIL entity-page\/record 1440x900 dark/);
  assert.match(summary, /dx=\+24/);
});

void test("geometryInvariantSchema and routesSchema accept valid invariants and reject invalid shapes", () => {
  assert.ok(
    geometryInvariantSchema.safeParse({
      kind: "position",
      selector: "[data-region='relations']",
      relativeTo: "[data-region='body']",
      relation: "right-of",
      viewports: [1440],
    }).success,
  );
  assert.ok(
    !geometryInvariantSchema.safeParse({
      kind: "columns",
      container: "[data-region='properties']",
      item: ".row",
      expected: 0,
    }).success,
  );
  assert.ok(
    routesSchema.safeParse([
      {
        screenId: "entity-page",
        fixtures: [
          {
            id: "record",
            route: "/#object/doc.use-case/{use-case}",
            frameIds: ["LBQQ_K0GIH"],
            geometry: [{ kind: "no-overflow" }],
          },
        ],
      },
    ]).success,
  );
});

void test("geometryInvariantSchema rejects non-positive minItems", () => {
  assert.ok(
    !geometryInvariantSchema.safeParse({
      kind: "columns",
      container: "[data-region='properties'] dl.ui-definition-list",
      item: ":scope > div",
      expected: 1,
      minItems: 0,
    }).success,
  );
});

void test("every geometry rule in doop-screen-routes.json is synced into design/doop-spec/*.json", () => {
  const routes = JSON.parse(readFileSync("design/doop-screen-routes.json", "utf8")) as Route[];
  let checked = 0;
  for (const route of routes) {
    const withGeometry = route.fixtures.filter((fixture) => fixture.geometry?.length);
    if (!withGeometry.length) continue;
    const contract = JSON.parse(readFileSync(`design/doop-spec/${route.screenId}.json`, "utf8")) as ScreenContract;
    for (const fixture of withGeometry) {
      const target = contract.fixtures.find((item) => item.id === fixture.id);
      assert.ok(target, `${route.screenId}/${fixture.id} missing in design/doop-spec/${route.screenId}.json`);
      assert.deepEqual(
        target.geometry,
        fixture.geometry,
        `${route.screenId}/${fixture.id} geometry out of sync between routes and doop-spec`,
      );
      checked++;
    }
  }
  assert.ok(checked >= 2, "Expected at least entity-page/record and catalog/catalog geometry contracts");
});
