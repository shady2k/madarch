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

void test("entity dependency gate rejects broken directions and duplicate relations", () => {
  const dup = { ...root, out: ["rel", "rel"] };
  assert.match(validateEntityDag([dup])[0]?.message ?? "", /Duplicate out relation: rel/);

  const badOut = { ...root, out: ["links"], endpoints: { links: { from: ["other"], to: ["target"] } } };
  assert.match(validateEntityDag([badOut])[0]?.message ?? "", /Broken out direction for links/);

  const badIn = { ...root, in: ["links"], endpoints: { links: { from: ["other"], to: ["target"] } } };
  assert.match(validateEntityDag([badIn])[0]?.message ?? "", /Broken in direction for links/);
});

void test("entity dependency gate rejects incompatible keyEdge inverses", () => {
  const edgeChild = {
    ...child,
    out: ["parent"],
    keyEdge: { relationType: "parent", side: "from", target: "a" },
  };
  const missingInverse = validateEntityDag([{ ...root, in: [] }, edgeChild]);
  assert.match(missingInverse[0]?.message ?? "", /Broken keyEdge inverse: a\.relations\.in missing parent/);

  const wrongEp = { ...root, in: ["parent"], endpoints: { parent: { from: ["other"], to: ["a"] } } };
  assert.match(validateEntityDag([wrongEp, edgeChild])[0]?.message ?? "", /Incompatible keyEdge endpoints/);

  const validOwner = { ...root, in: ["parent"], endpoints: { parent: { from: ["b"], to: ["a"] } } };
  assert.deepEqual(validateEntityDag([validOwner, edgeChild]), []);
});
