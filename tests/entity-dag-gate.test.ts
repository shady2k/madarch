import assert from "node:assert/strict";
import test from "node:test";
import { checkEntityDag, validateEntityDag } from "../gates/entity-dag.ts";

const root = { kind: "a", file: "a.ts", mode: "root", relations: [], parents: [] };
const child = {
  kind: "b",
  file: "b.ts",
  mode: "dependencies",
  relations: ["parent"],
  parents: [{ relation: "parent", targets: ["a"] }],
};
void test("entity dependency gate checks all plugins", () => assert.deepEqual(checkEntityDag(process.cwd()), []));
void test("entity dependency gate rejects cycles, missing declarations and broken references", () => {
  assert.deepEqual(validateEntityDag([root, child]), []);
  assert.match(validateEntityDag([{ ...child, kind: "a" }])[0]?.message ?? "", /Dependency cycle/);
  assert.match(validateEntityDag([{ ...root, mode: undefined }])[0]?.message ?? "", /Declare root/);
  assert.match(validateEntityDag([child])[0]?.message ?? "", /Unknown target/);
  assert.match(validateEntityDag([root, { ...child, relations: [] }])[0]?.message ?? "", /Undeclared relation/);
});
