import { expect, test } from "bun:test";
import { runUiKitGuardsFixtures } from "./ui-kit-guards.fixtures.ts";

test("paired UI Kit guard fixtures run cleanly", () => {
  expect(runUiKitGuardsFixtures()).toBeGreaterThan(0);
});
