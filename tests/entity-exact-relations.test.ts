import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsEntityRelation,
  allowsWorkspaceEntityRelation,
  workspaceRelationIndex,
} from "../apps/madarch/src/entities.ts";
import { describeRelationIndex } from "../packages/entity-runtime/src/schema.ts";
import { schema as criterion } from "../plugins/entity/acceptance-criterion/src/schema.ts";
import { schema as requirement } from "../plugins/entity/requirement/src/schema.ts";
import { schema as testCase } from "../plugins/entity/test-case/src/schema.ts";
import { schema as testResult } from "../plugins/entity/test-result/src/schema.ts";

void test("verification only allows declared triples", () => {
  assert.equal(allowsEntityRelation("verifies", "requirement", "requirement"), false);
  assert.equal(allowsEntityRelation("verifies", "requirement", "module"), false);
  assert.equal(allowsEntityRelation("verifies", "test-case", "module"), false);
  assert.equal(allowsEntityRelation("verifies", "acceptance-criterion", "module"), true);
  assert.equal(allowsEntityRelation("verifies", "test-case", "requirement"), true);
  assert.equal(allowsEntityRelation("checks", "test-case", "acceptance-criterion"), true);
  assert.equal(allowsEntityRelation("test-result-test", "test-result", "test-case"), true);
});

void test("one declaration supplies both sides of the index", () => {
  const index = describeRelationIndex([requirement, criterion, testCase, testResult]);
  const incoming = index.inverse.get("requirement")?.filter(({ relation }) => relation === "verifies");
  assert.ok(incoming);
  assert.deepEqual(incoming.map(({ from }) => from).sort(), ["acceptance-criterion", "test-case"]);
  const outgoing = index.outgoing.get("acceptance-criterion")?.find(({ to }) => to === "requirement");
  assert.ok(outgoing?.labels?.ru[1]);
  assert.equal(
    incoming.find(({ from }) => from === "acceptance-criterion"),
    outgoing,
  );
  assert.equal(outgoing.class, "one-of");
});

void test("exact links follow workspace enablement without rebuilding their declarations", () => {
  const active = new Set(["test-case", "requirement"]);
  const enabled = (id: string) => active.has(id);
  const allows = () => allowsWorkspaceEntityRelation("verifies", "test-case", "requirement", enabled);
  assert.equal(allows(), true);
  assert.ok(
    workspaceRelationIndex(enabled)
      .inverse.get("requirement")
      ?.some(({ from }) => from === "test-case"),
  );
  active.delete("requirement");
  assert.equal(allows(), false);
  assert.equal(workspaceRelationIndex(enabled).inverse.has("requirement"), false);
  assert.equal(
    workspaceRelationIndex(enabled)
      .outgoing.get("test-case")
      ?.some(({ to }) => to === "requirement") ?? false,
    false,
  );
  active.add("requirement");
  assert.equal(allows(), true);
});
