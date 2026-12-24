import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildKindDependencies,
  toggleKindWithDependencies,
  transitiveDependents,
  transitiveOwners,
} from "../plugins/page/automations/src/kinds.tsx";

type Op = Parameters<typeof buildKindDependencies>[0][number];

function op(owner: string, entityKind: string, requiredOwner?: string): Op {
  return {
    name: `${owner}.list`,
    description: `${owner} list`,
    owner,
    entityKind,
    collection: {
      space: "Code",
      label: owner,
      columns: ["title"],
      ...(requiredOwner ? { requiredOwner } : {}),
    },
  };
}

const OPS: readonly Op[] = [
  op("repository", "code.repository"),
  op("directory", "code.directory"),
  op("file", "code.file", "repository"),
  op("symbol", "code.symbol", "file"),
];

const ALL = ["code.repository", "code.directory", "code.file", "code.symbol"];

void test("ALX-5452: selecting a kind auto-selects transitive required owners", () => {
  const deps = buildKindDependencies(OPS);
  assert.deepEqual(transitiveOwners("code.file", deps), ["code.repository"]);
  assert.deepEqual(transitiveOwners("code.symbol", deps), ["code.file", "code.repository"]);
  assert.deepEqual(transitiveOwners("code.directory", deps), []);

  const fileToggle = toggleKindWithDependencies(ALL, [], "code.file", deps);
  assert.deepEqual(fileToggle.next, ["code.repository", "code.file"]);
  assert.deepEqual(fileToggle.added, ["code.repository"]);
  assert.deepEqual(fileToggle.removed, []);

  const symbolToggle = toggleKindWithDependencies(ALL, [], "code.symbol", deps);
  assert.deepEqual(symbolToggle.next, ["code.repository", "code.file", "code.symbol"]);
  assert.deepEqual(symbolToggle.added, ["code.file", "code.repository"]);
  assert.deepEqual(symbolToggle.removed, []);
});

void test("ALX-5452: unselecting a required owner removes transitive dependents", () => {
  const deps = buildKindDependencies(OPS);
  assert.deepEqual(transitiveDependents("code.repository", deps), ["code.file", "code.symbol"]);

  const dropRepo = toggleKindWithDependencies(ALL, ALL, "code.repository", deps);
  assert.deepEqual(dropRepo.next, ["code.directory"]);
  assert.deepEqual(dropRepo.added, []);
  assert.deepEqual(dropRepo.removed, ["code.file", "code.symbol"]);

  const dropFile = toggleKindWithDependencies(ALL, ALL, "code.file", deps);
  assert.deepEqual(dropFile.next, ["code.repository", "code.directory"]);
  assert.deepEqual(dropFile.added, []);
  assert.deepEqual(dropFile.removed, ["code.symbol"]);
});
