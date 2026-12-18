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
import { executeGraphql } from "../src/graph/graphql-execute.js";
import { SQL_TRANSACTION_KINDS } from "../src/sql-driver.js";
import { createTestDatabaseOwner } from "./test-database.js";
import { bindTestWriteCapability } from "./write-capability-fixture.js";
import { gitEnv } from "./git-env.js";
import { SAMPLE_IDENTITY } from "./knowledge-fixture.js";

let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "madarch-milestone-traversal-"));
});

afterAll(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

test("1000 dual-path tasks deduplicate across paths without triggering the 2000-node truncation limit", async () => {
  const folder = join(root, "dual-path-product");
  mkdirSync(join(folder, "madarch/kinds/work/planning"), { recursive: true });
  mkdirSync(join(folder, "templates"), { recursive: true });
  writeFileSync(join(folder, "workspace.yaml"), "schemaVersion: 1\nid: 5e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d78\nname: Dual Path Product\n");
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
  from: [milestone, stage]
  to: [stage, task]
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
  writeFileSync(join(folder, "madarch/kinds/work/planning/stage.yaml"), `id: local.stage
purpose: work
definition: Stage
sources: [https://example.test/s]
acquisition: [conversation]
relation-constraints: { out: [hasPart], in: [hasPart] }
template-policy: page
source: graph
title: name
labels: { en: { one: Stage, many: Stages }, ru: { one: Этап, many: Этапы } }
description: { en: Stage, ru: Этапы }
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
  execFileSync("git", ["commit", "-qm", "dual path product"], { cwd: folder, env: git });

  const validated = validateProductManifests(folder);
  if (!validated.ok) throw new Error("dual path product invalid: " + validated.findings.map(f => `${f.file}:${f.line}: ${f.message}`).join("; "));
  if (validated.value === undefined) throw new Error("missing validated manifest");
  const manifest = validated.value.manifest;
  const contract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(owner, validated.value);
    const mDual = { kind: "milestone", key: { name: "M-dual-1000" } };
    const sDual = { kind: "stage", key: { name: "S-dual" } };
    const dualTasks = Array.from({ length: 1000 }, (_, i) => ({
      kind: "task",
      key: { key: `DUAL-${i}` },
      values: { key: `DUAL-${i}` },
      producer: "fixture",
      producerVersion: "1",
    }));
    await owner.transaction(SQL_TRANSACTION_KINDS.write, async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { ...mDual, values: { name: "M-dual-1000" }, producer: "fixture", producerVersion: "1" },
          { ...sDual, values: { name: "S-dual" }, producer: "fixture", producerVersion: "1" },
          ...dualTasks,
        ],
        edges: [
          { kind: "hasPart", from: mDual, to: sDual, producer: "fixture", producerVersion: "1" },
          ...dualTasks.map((t) => ({ kind: "hasPart", from: mDual, to: t, producer: "fixture", producerVersion: "1" })),
          ...dualTasks.map((t) => ({ kind: "hasPart", from: sDual, to: t, producer: "fixture", producerVersion: "1" })),
        ],
        removals: [],
      });
    });

    const mDualUid = (await owner.run((tx) => readKindAssertions(tx, "vertex", "milestone", ["name"], { contract }))).find((r) => r.key["name"] === "M-dual-1000")!.uid;
    const sDualUid = (await owner.run((tx) => readKindAssertions(tx, "vertex", "stage", ["name"], { contract }))).find((r) => r.key["name"] === "S-dual")!.uid;
    const dualRes = await executeGraphql(owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: `query($id: ID!) { relatedHierarchy(id: $id, steps: [{ edge: "hasPart", direction: OUT }], groupKinds: ["stage"], excludeKinds: ["stage"], first: 50) { totalCount truncated pageInfo { hasNextPage } edges { group { id } } } }`,
      variables: { id: mDualUid },
    });
    const dualData = (dualRes.body as { data?: Record<string, unknown> }).data?.["relatedHierarchy"] as { totalCount: number; truncated: boolean; pageInfo: { hasNextPage: boolean }; edges: { group: { id: string } | null }[] };
    expect(dualData.totalCount).toBe(1000);
    expect(dualData.truncated).toBe(false);
    expect(dualData.pageInfo.hasNextPage).toBe(true);
    expect(dualData.edges.every((e) => e.group?.id === sDualUid)).toBe(true);
  } finally {
    await owner.close();
  }
}, 60_000);
