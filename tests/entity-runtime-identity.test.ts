import assert from "node:assert/strict";
import { test } from "node:test";
import { entityId, keyId, requiredEdgeId } from "../packages/entity-runtime/src/identity.ts";

void test("entity keys retain the existing owned and legacy identifiers", async () => {
  assert.equal(
    await entityId("component", ["Parser", "service-1"]),
    "component-b39285f18efd550b593c707ce31f0099d493bb56e8459d84836fe437e0a8b059",
  );
  assert.equal(
    await keyId({ prefix: "module", key: ["name"], legacyKey: ["oldName"] }, ["Ядро"], "service-1"),
    "module-0d44eb253a83cd0e8e9288d33a754d56d1257768c610933eb3dbf467e6bb921b",
  );
});

void test("required relation identifiers retain their numeric slot", async () => {
  assert.equal(
    await requiredEdgeId("partOf", "module-1", 2),
    "rel-5b534f0b3a270430cef86b482566807d028efce1157f617efe8c7494254e74cd",
  );
});
