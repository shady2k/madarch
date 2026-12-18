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
import { composePage, splitResponse, type Bootstrap } from "../src/page-contract/index.js";
import { CATALOG_FILES } from "../src/knowledge/catalog-assets.js";
import { SQL_TRANSACTION_KINDS } from "../src/sql-driver.js";
import { createTestDatabaseOwner } from "./test-database.js";
import { bindTestWriteCapability } from "./write-capability-fixture.js";
import { gitEnv } from "./git-env.js";
import { SAMPLE_IDENTITY } from "./knowledge-fixture.js";

let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "madarch-milestone-custom-"));
});

afterAll(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

test("milestone overview honors catalog hierarchy edge, custom statusWorkflow field, maxDepth overflow, and cycles", async () => {
  const folder = join(root, "custom-hierarchy-product");
  mkdirSync(join(folder, "madarch/kinds/work/planning"), { recursive: true });
  mkdirSync(join(folder, "madarch/kinds/work/execution"), { recursive: true });
  mkdirSync(join(folder, "templates"), { recursive: true });
  writeFileSync(join(folder, "workspace.yaml"), "schemaVersion: 1\nid: 5e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d77\nname: Custom Catalog Product\n");
  writeFileSync(join(folder, "madarch/catalog.yaml"), `language: en
purposes:
  work: { labels: { en: Work, ru: Работы }, order: 10 }
groups:
  work: { en: Work, ru: Работы, short: { en: Work, ru: Работы }, open: true }
  work.planning: { en: Planning, ru: Планирование, short: { en: Planning, ru: Планирование }, parent: work }
  work.execution: { en: Execution, ru: Выполнение, short: { en: Execution, ru: Выполнение }, parent: work }
catalog:
  subgroup-kind-bound: 12
  attributes: [state]
  origin-marks: [conversation]
  extractor-mark: extractor
  template-policies: [page, member, none]
  relations:
    belongs_to: null
    hasPart: null
    blocks: null
properties:
  state: { en: State, ru: Состояние }
  priority: { en: Priority, ru: Приоритет }
  queue_position: { en: Position, ru: Позиция }
edges:
- name: belongs_to
  from: [milestone, stage, task]
  to: [milestone, stage, task]
  behaviour: hierarchy
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: belongs to, in: contains }, ru: { out: входит в, in: включает } }
- name: hasPart
  from: [milestone, stage, task]
  to: [stage, task]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: has part, in: part of }, ru: { out: содержит, in: часть } }
- name: blocks
  from: [task]
  to: [task]
  behaviour: acyclic
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: blocks, in: blocked by }, ru: { out: блокирует, in: заблокирована } }
values:
  priority:
    labels: { en: Priority, ru: Приоритет }
    entries:
      - { value: p1, labels: { en: High, ru: Высокий }, order: 10 }
semantic-bindings:
  work-queue:
    kind: task
    fields: { urgency: priority, position: queue_position, state: state }
    values: { urgency: { valueSet: priority } }
    edges:
      hierarchy: { kind: belongs_to, direction: from }
      prerequisite: { kind: blocks, direction: to }
`);
  writeFileSync(join(folder, "madarch/kinds/work/planning/milestone.yaml"), `id: local.milestone
purpose: work
definition: Milestone
sources: [https://example.test/m]
acquisition: [conversation]
relation-constraints: { out: [hasPart], in: [belongs_to] }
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
relation-constraints: { out: [belongs_to, hasPart], in: [belongs_to, hasPart] }
template-policy: page
source: graph
title: name
labels: { en: { one: Stage, many: Stages }, ru: { one: Этап, many: Этапы } }
description: { en: Stage, ru: Этапы }
fields:
  - { name: name, type: text, producers: [person] }
key: [name]
`);
  writeFileSync(join(folder, "madarch/kinds/work/execution/task.yaml"), `id: local.task
purpose: work
definition: Task with custom state field
sources: [https://example.test/t]
acquisition: [conversation]
relation-constraints: { out: [belongs_to, hasPart, blocks], in: [belongs_to, hasPart, blocks] }
template-policy: page
source: graph
title: title
labels: { en: { one: Task, many: Tasks }, ru: { one: Задача, many: Задачи } }
description: { en: Task, ru: Задачи }
details:
  - field: state
    statuses: [queued, active, blocked, shipped]
    satisfies: [shipped]
    queue: { ready: queued, claimed: active }
    transitions:
      - { from: queued, to: active }
      - { from: active, to: queued }
      - { from: queued, to: blocked }
      - { from: blocked, to: active }
      - { from: active, to: shipped }
fields:
  - { name: key, type: text, producers: [person] }
  - { name: title, type: text, producers: [person] }
  - { name: state, type: text, nullable: true, producers: [person] }
  - { name: priority, type: text, nullable: true, producers: [person] }
  - { name: queue_position, type: integer, nullable: true, producers: [person] }
key: [key]
`);
  for (const name of ["entity", "catalogue", "catalogue-entity", "native-task", "milestone"]) {
    writeFileSync(join(folder, `templates/${name}.yaml`), CATALOG_FILES[`templates/pages/${name}.yaml`]!);
  }
  const git = gitEnv(SAMPLE_IDENTITY);
  execFileSync("git", ["init", "-q"], { cwd: folder, env: git });
  execFileSync("git", ["add", "-A"], { cwd: folder, env: git });
  execFileSync("git", ["commit", "-qm", "custom hierarchy product"], { cwd: folder, env: git });

  const validated = validateProductManifests(folder);
  if (!validated.ok) throw new Error("custom product manifest invalid: " + validated.findings.map(f => `${f.file}:${f.line}: ${f.message}`).join("; "));
  if (validated.value === undefined) throw new Error("missing validated manifest");
  const manifest = validated.value.manifest;
  const contract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(owner, validated.value);
    const mCustom = { kind: "milestone", key: { name: "M-custom" } };
    const sCustom = { kind: "stage", key: { name: "S-custom" } };
    const tParent = { kind: "task", key: { key: "CUST-1" } };
    const tChild = { kind: "task", key: { key: "CUST-2" } };
    const tLeaf = { kind: "task", key: { key: "CUST-3" } };
    const mCycle = { kind: "milestone", key: { name: "M-cycle" } };
    const sCycle = { kind: "stage", key: { name: "S-cycle" } };
    const tCycle = { kind: "task", key: { key: "CYCLE-1" } };

    await owner.transaction(SQL_TRANSACTION_KINDS.write, async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { ...mCustom, values: { name: "M-custom" }, producer: "fixture", producerVersion: "1" },
          { ...sCustom, values: { name: "S-custom" }, producer: "fixture", producerVersion: "1" },
          { ...tParent, values: { key: "CUST-1", title: "Custom parent task", state: "active" }, producer: "fixture", producerVersion: "1" },
          { ...tChild, values: { key: "CUST-2", title: "Custom child task", state: "shipped" }, producer: "fixture", producerVersion: "1" },
          { ...tLeaf, values: { key: "CUST-3", title: "Custom leaf task", state: "queued" }, producer: "fixture", producerVersion: "1" },
          { ...mCycle, values: { name: "M-cycle" }, producer: "fixture", producerVersion: "1" },
          { ...sCycle, values: { name: "S-cycle" }, producer: "fixture", producerVersion: "1" },
          { ...tCycle, values: { key: "CYCLE-1", title: "Cycle task", state: "queued" }, producer: "fixture", producerVersion: "1" },
        ],
        edges: [
          { kind: "belongs_to", from: sCustom, to: mCustom, producer: "fixture", producerVersion: "1" },
          { kind: "belongs_to", from: tParent, to: sCustom, producer: "fixture", producerVersion: "1" },
          { kind: "belongs_to", from: tChild, to: tParent, producer: "fixture", producerVersion: "1" },
          { kind: "belongs_to", from: tLeaf, to: tChild, producer: "fixture", producerVersion: "1" },
          { kind: "hasPart", from: mCycle, to: sCycle, producer: "fixture", producerVersion: "1" },
          { kind: "hasPart", from: sCycle, to: tCycle, producer: "fixture", producerVersion: "1" },
          { kind: "hasPart", from: tCycle, to: sCycle, producer: "fixture", producerVersion: "1" },
        ],
        removals: [],
      });
    });

    const milestones = await owner.run((tx) => readKindAssertions(tx, "vertex", "milestone", ["name"], { contract }));
    const mCustomUid = milestones.find((r) => r.key["name"] === "M-custom")!.uid;
    const mCycleUid = milestones.find((r) => r.key["name"] === "M-cycle")!.uid;

    const bootRes = await executeGraphql(owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: `{ bootstrap { structureRevision language home { id kind template } catalogueTemplate templates { name body } recordTemplates { kind template } ownTemplates { id template } roles roleLeads { role lead } } }`,
    });
    const bootstrap = ((bootRes.body as { data?: Record<string, unknown> }).data as { bootstrap: Bootstrap }).bootstrap;

    const customPage = composePage(bootstrap, { kind: "milestone", id: mCustomUid });
    expect(customPage.findings).toEqual([]);
    const customRes = await executeGraphql(owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: customPage.operation,
      variables: customPage.variables,
    });
    expect((customRes.body as MessageBody).errors).toBeUndefined();
    const customData = splitResponse(customPage, (customRes.body as { data?: Record<string, unknown> }).data as Record<string, unknown>) as Record<string, any>;
    expect(customData["stages"].edges.map((e: any) => e.node.label)).toEqual(["S-custom"]);
    const customWork = customData["workOverview"].edges as { depth: number; viaEdge: string; node: { label: string; statusWorkflow: { field: string; satisfies: string[] }; details: { name: string; value: unknown }[] } }[];
    expect(customWork.map((e) => e.node.label).sort()).toEqual(["Custom child task", "Custom leaf task", "Custom parent task"]);
    expect(customWork.every((e) => e.viaEdge === "belongs_to")).toBe(true);
    const childRow = customWork.find((e) => e.node.label === "Custom child task")!;
    expect(childRow.node.statusWorkflow.field).toBe("state");
    expect(childRow.node.details.find((d) => d.name === "state")?.value).toBe("shipped");

    const shallowRes = await executeGraphql(owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: `query($id: ID!) { relatedHierarchy(id: $id, steps: [{ edge: "belongs_to", direction: IN }], excludeKinds: ["stage"], maxDepth: 2) { totalCount truncated edges { node { label } } } }`,
      variables: { id: mCustomUid },
    });
    expect((shallowRes.body as { data?: Record<string, unknown> }).data?.["relatedHierarchy"]).toMatchObject({ totalCount: 1, truncated: true });

    const cycleRes = await executeGraphql(owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: `query($id: ID!) { relatedHierarchy(id: $id, steps: [{ edge: "hasPart", direction: OUT }], maxDepth: 2) { totalCount truncated } }`,
      variables: { id: mCycleUid },
    });
    expect((cycleRes.body as { data?: Record<string, unknown> }).data?.["relatedHierarchy"]).toMatchObject({ totalCount: 2, truncated: false });
  } finally {
    await owner.close();
  }
}, 60_000);
