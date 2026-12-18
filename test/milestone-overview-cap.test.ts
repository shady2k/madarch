import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateProductManifests, publishValidatedManifests } from "../src/graph/manifest-publication.js";
import { graphContractOf } from "../src/fill/stages/plugin-contract.js";
import { withManifestContract } from "../src/graph/manifest-contract.js";
import { withAssertionContract } from "../src/graph/system-contract.js";
import { readKindAssertions } from "../src/graph/records.js";
import { publishGraphDrafts } from "../src/graph/write.js";
import { executeGraphql, type MessageBody } from "../src/graph/graphql-execute.js";
import { SQL_TRANSACTION_KINDS } from "../src/sql-driver.js";
import { createTestDatabaseOwner } from "./test-database.js";
import { bindTestWriteCapability } from "./write-capability-fixture.js";
import { gitEnv } from "./git-env.js";
import { SAMPLE_IDENTITY } from "./knowledge-fixture.js";

let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "madarch-milestone-cap-"));
});

afterAll(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

test("relatedHierarchy caps unique traversal nodes at 2000 and marks truncated=true", async () => {
  const folder = join(root, "cap-product");
  mkdirSync(join(folder, "madarch/kinds/work/planning"), { recursive: true });
  mkdirSync(join(folder, "templates"), { recursive: true });
  writeFileSync(join(folder, "workspace.yaml"), "schemaVersion: 1\nid: 6e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d88\nname: Cap Product\n");
  writeFileSync(join(folder, "madarch/catalog.yaml"), `language: en
purposes:
  work: { labels: { en: Work, ru: Работы }, order: 10 }
groups:
  work: { en: Work, ru: Работы, short: { en: Work, ru: Работы }, open: true }
  work.planning: { en: Planning, ru: Планирование, short: { en: Planning, ru: Планирование }, parent: work }
catalog:
  subgroup-kind-bound: 12
  attributes: [tag]
  origin-marks: [conversation]
  extractor-mark: extractor
  template-policies: [page, member, none]
  relations:
    hasPart: null
properties:
  tag: { en: Tag, ru: Тег }
edges:
- name: hasPart
  from: [milestone]
  to: [task]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: has part, in: part of }, ru: { out: содержит, in: часть } }
`);
  writeFileSync(join(folder, "madarch/kinds/work/planning/milestone.yaml"), `id: local.milestone
purpose: work
definition: Milestone
sources: [https://example.test/m]
acquisition: [conversation]
relation-constraints: { out: [hasPart], in: [] }
template-policy: page
source: graph
title: name
labels: { en: { one: Milestone, many: Milestones }, ru: { one: Веха, many: Вехи } }
description: { en: Milestone, ru: Веха }
fields:
  - { name: name, type: text, producers: [person] }
key: [name]
`);
  writeFileSync(join(folder, "madarch/kinds/work/planning/task.yaml"), `id: local.task
purpose: work
definition: Task
sources: [https://example.test/t]
acquisition: [conversation]
relation-constraints: { out: [], in: [hasPart] }
template-policy: page
source: graph
title: key
labels: { en: { one: Task, many: Tasks }, ru: { one: Задача, many: Задачи } }
description: { en: Task, ru: Задачи }
fields:
  - { name: key, type: text, producers: [person] }
key: [key]
`);
  writeFileSync(join(folder, "templates/entity.yaml"), "template: entity\nsections: []\n");
  const git = gitEnv(SAMPLE_IDENTITY);
  execFileSync("git", ["init", "-q"], { cwd: folder, env: git });
  execFileSync("git", ["add", "-A"], { cwd: folder, env: git });
  execFileSync("git", ["commit", "-qm", "cap product"], { cwd: folder, env: git });

  const validated = validateProductManifests(folder);
  if (!validated.ok) throw new Error("cap product manifest invalid: " + validated.findings.map(f => `${f.file}:${f.line}: ${f.message}`).join("; "));
  if (validated.value === undefined) throw new Error("missing validated manifest");
  const manifest = validated.value.manifest;
  const contract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(owner, validated.value);
    const mOver = { kind: "milestone", key: { name: "M-over-2000" } };
    const overTasks = Array.from({ length: 2001 }, (_, i) => ({
      kind: "task",
      key: { key: `CAP-${i}` },
      values: { key: `CAP-${i}` },
      producer: "fixture",
      producerVersion: "1",
    }));
    await owner.transaction(SQL_TRANSACTION_KINDS.write, async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { ...mOver, values: { name: "M-over-2000" }, producer: "fixture", producerVersion: "1" },
          ...overTasks,
        ],
        edges: overTasks.map((t) => ({ kind: "hasPart", from: mOver, to: t, producer: "fixture", producerVersion: "1" })),
        removals: [],
      });
    });
    const mOverUid = (await owner.run((tx) => readKindAssertions(tx, "vertex", "milestone", ["name"], { contract }))).find((r) => r.key["name"] === "M-over-2000")!.uid;
    const overRes = await executeGraphql(owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: `query($id: ID!) { relatedHierarchy(id: $id, steps: [{ edge: "hasPart", direction: OUT }], first: 50) { totalCount truncated } }`,
      variables: { id: mOverUid },
    });
    expect((overRes.body as MessageBody).errors).toBeUndefined();
    expect((overRes.body as { data?: Record<string, unknown> }).data?.["relatedHierarchy"]).toMatchObject({ totalCount: 2000, truncated: true });
  } finally {
    await owner.close();
  }
}, 60_000);
