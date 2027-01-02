import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ScreenIndex } from "../tools/doop-sync/screen-model.ts";
import { runScreenSpec } from "../tools/doop-sync/screen-spec.ts";

const frame = (frameId: string, statusCategory: string) => ({
  frameId,
  statusCategory,
  revision: "r1",
  viewport: { width: 1440, height: 900 },
  instances: [],
});

void test("bound drafts are imported and other drafts require an explicit opt-in", () => {
  const dir = mkdtempSync(join(tmpdir(), "doop-screen-spec-"));
  try {
    const snapshot = join(dir, "snapshot.json");
    const routes = join(dir, "routes.json");
    writeFileSync(
      snapshot,
      JSON.stringify({
        canvasId: "canvas",
        frames: [frame("bound", "draft"), frame("unbound", "draft"), frame("live", "approved")],
      }),
    );
    writeFileSync(
      routes,
      JSON.stringify([
        { screenId: "onboarding", fixtures: [{ id: "connect", route: "/#onboarding", frameIds: ["bound"] }] },
      ]),
    );
    const importScreens = (...args: string[]) => {
      let index: ScreenIndex = {};
      assert.equal(
        runScreenSpec(["--snapshot", snapshot, "--routes", routes, ...args], (value) => {
          index = JSON.parse(value) as ScreenIndex;
        }),
        0,
      );
      return index;
    };
    const routed = importScreens();
    assert.equal(routed.onboarding?.frames[0]?.frameId, "bound");
    assert.deepEqual(Object.keys(routed), ["live", "onboarding"]);
    assert.deepEqual(Object.keys(importScreens("--include-draft")), ["live", "onboarding", "unbound"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
