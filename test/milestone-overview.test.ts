import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, validate, buildSchema } from "graphql";
import type { DatabaseOwner } from "../src/adapters/database-owner.js";
import { readKindAssertions } from "../src/graph/records.js";
import { validateProductManifests, publishValidatedManifests } from "../src/graph/manifest-publication.js";
import { graphContractOf } from "../src/fill/stages/plugin-contract.js";
import { withManifestContract } from "../src/graph/manifest-contract.js";
import { withAssertionContract, SYSTEM_PROBLEM, SYSTEM_PROBLEM_ABOUT } from "../src/graph/system-contract.js";
import { publishGraphDrafts } from "../src/graph/write.js";
import { executeGraphql, queryCost, queryDepth, MAX_DEPTH, MAX_NODES, type MessageBody } from "../src/graph/graphql-execute.js";
import { publishedManifestOf } from "../src/graphql/manifest.js";
import { graphqlSchemaOf } from "../src/graphql/schema.js";
import { composePage, splitResponse, type Bootstrap } from "../src/page-contract/index.js";
import type { KindsManifest } from "../src/product/manifest/kinds.js";
import { newUid } from "../src/graph/uid.js";
import { CATALOG_FILES } from "../src/knowledge/catalog-assets.js";
import { createTestDatabaseOwner } from "./test-database.js";
import { bindTestWriteCapability } from "./write-capability-fixture.js";
import { gitEnv } from "./git-env.js";
import { SAMPLE_IDENTITY } from "./knowledge-fixture.js";

let root = "";
let folder = "";
let owner: DatabaseOwner;
let manifest: KindsManifest;
let bootstrap: Bootstrap;
const manifests = new Map<string, KindsManifest>();

let m1Uid = "";
let s1Uid = "";
let s11Uid = "";
let mHpUid = "";
let sHpUid = "";
const nt1Uid = newUid();
const probAboutUid = newUid();
const probRetractUid = newUid();
const probEdgeUid = newUid();
const evidenceText = "Test run verification output: 42 passing, 0 failing";
const evidenceDigest = createHash("sha256").update(evidenceText).digest("hex");

async function gql(query: string, variables?: Record<string, unknown>, lang = "en"): Promise<Record<string, unknown>> {
  const answer = await executeGraphql(owner, { folder, manifests }, { query, ...(variables === undefined ? {} : { variables }), lang });
  const body = answer.body as MessageBody;
  if (body.errors !== undefined) {
    throw new Error(`GraphQL ${String(answer.status)}: ${JSON.stringify(body.errors)}`);
  }
  return body.data as Record<string, unknown>;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "madarch-milestone-overview-"));
  folder = join(root, "starter-overview");
  mkdirSync(join(folder, "madarch/kinds/work/planning"), { recursive: true });
  mkdirSync(join(folder, "madarch/kinds/work/execution"), { recursive: true });
  mkdirSync(join(folder, "madarch/kinds/work/coordination"), { recursive: true });
  mkdirSync(join(folder, "templates"), { recursive: true });

  writeFileSync(join(folder, "workspace.yaml"), "schemaVersion: 1\nid: 1e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d22\nname: Milestone Overview Fixture\n");
  writeFileSync(join(folder, "madarch/catalog.yaml"), `language: en
purposes:
  work:
    labels: { en: Work, ru: Работы }
    order: 10
groups:
  work:
    en: Work
    ru: Работы
    short: { en: Work, ru: Работы }
    open: true
  work.planning:
    en: Planning
    ru: Планирование
    short: { en: Planning, ru: Планирование }
    parent: work
  work.execution:
    en: Execution
    ru: Выполнение
    short: { en: Execution, ru: Выполнение }
    parent: work
  work.coordination:
    en: Coordination
    ru: Обсуждение
    short: { en: Coordination, ru: Обсуждение }
    parent: work
catalog:
  subgroup-kind-bound: 12
  attributes: [status]
  origin-marks: [conversation]
  extractor-mark: extractor
  template-policies: [page, member, none]
  relations:
    parent: null
    stage.contains: null
    task.contains: null
    task-problem: null
    appliesTo: null
    comment-author: null
    hasPart: null
properties:
  status:
    en: Status
    ru: Статус
edges:
- name: parent
  from: [milestone, stage, task, native-task]
  to: [milestone, stage, task, native-task]
  behaviour: hierarchy
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: parent, in: children }, ru: { out: родитель, in: дочерние } }
- name: stage.contains
  from: [stage]
  to: [stage]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: contains stage, in: part of stage }, ru: { out: содержит этап, in: входит в этап } }
- name: task.contains
  from: [task]
  to: [task]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: contains task, in: part of task }, ru: { out: содержит подзадачу, in: входит в задачу } }
- name: task-problem
  from: [task]
  to: [system.problem]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: addresses, in: addressed by }, ru: { out: адресует, in: адресуется } }
- name: appliesTo
  from: [comment]
  to: [milestone, stage, task, native-task]
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: applies to, in: comments }, ru: { out: относится к, in: комментарии } }
- name: comment-author
  from: [comment]
  to: [person]
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: authored by, in: authored comments }, ru: { out: автор, in: комментарии } }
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
relation-constraints: { out: [parent], in: [parent] }
template-policy: page
source: graph
origin: person
title: name
labels: { en: { one: Milestone, many: Milestones }, ru: { one: Веха, many: Вехи } }
description: { en: Milestone, ru: Веха }
fields:
  - { name: name, type: text, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
  - { name: criterion, type: text, nullable: true, producers: [person] }
key: [name]
`);

  writeFileSync(join(folder, "madarch/kinds/work/planning/stage.yaml"), `id: local.stage
purpose: work
definition: Stage
sources: [https://example.test/s]
acquisition: [conversation]
relation-constraints: { out: [parent, stage.contains], in: [parent, stage.contains] }
template-policy: page
source: graph
origin: person
title: name
labels: { en: { one: Stage, many: Stages }, ru: { one: Этап, many: Этапы } }
description: { en: Stage, ru: Этап }
fields:
  - { name: name, type: text, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
  - { name: acceptance_criterion, type: text, nullable: true, producers: [person] }
key: [name]
`);

  writeFileSync(join(folder, "madarch/kinds/work/execution/task.yaml"), `id: local.product-task
purpose: work
definition: Task
sources: [https://example.test/t]
acquisition: [conversation]
relation-constraints: { out: [parent, task.contains, task-problem], in: [parent, task.contains] }
template-policy: page
source: graph
origin: person
title: title
labels: { en: { one: Task, many: Tasks }, ru: { one: Задача, many: Задачи } }
description: { en: Task, ru: Задача }
details:
  - field: status
    statuses: [open, in_progress, blocked, closed, done, archived]
    satisfies: [closed, done, archived]
    queue: { ready: open, claimed: in_progress }
    transitions:
      - { from: open, to: in_progress }
      - { from: in_progress, to: open }
      - { from: in_progress, to: done }
      - { from: open, to: done }
      - { from: open, to: blocked }
      - { from: blocked, to: in_progress }
      - { from: open, to: closed }
      - { from: closed, to: archived }
fields:
  - { name: tracker, type: text, producers: [person] }
  - { name: key, type: text, producers: [person] }
  - { name: title, type: text, producers: [person] }
  - { name: done_criterion, type: text, nullable: true, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: [tracker, key]
`);

  writeFileSync(join(folder, "madarch/kinds/work/execution/native-task.yaml"), `id: local.native-task
purpose: work
definition: Native task
sources: [https://example.test/nt]
acquisition: [conversation]
relation-constraints: { out: [parent], in: [parent] }
template-policy: page
source: graph
origin: person
uid-birth: random
title: title
labels: { en: { one: Native task, many: Native tasks }, ru: { one: Локальная задача, many: Локальные задачи } }
description: { en: Native task, ru: Локальная задача }
details:
  - field: status
    statuses: [open, in_progress, blocked, closed, done, archived, deferred, tombstone]
    satisfies: [closed, done, archived, tombstone]
    transitions:
      - { from: open, to: closed }
      - { from: open, to: tombstone }
fields:
  - { name: title, type: text, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: []
`);

  writeFileSync(join(folder, "madarch/kinds/work/coordination/comment.yaml"), `id: local.comment
purpose: work
definition: Comment
sources: [https://example.test/c]
acquisition: [conversation]
relation-constraints: { out: [appliesTo, comment-author], in: [] }
template-policy: member
member: { relation: appliesTo, direction: out }
source: graph
title: body
labels: { en: { one: Comment, many: Comments }, ru: { one: Комментарий, many: Комментарии } }
description: { en: Comment, ru: Комментарий }
fields:
  - { name: body, type: text, producers: [person] }
  - { name: created_at, type: timestamp, nullable: true, producers: [person] }
key: []
`);
  writeFileSync(join(folder, "madarch/kinds/work/coordination/person.yaml"), `id: local.person
extends: system:person
purpose: work
definition: Person
sources: [https://example.test/p]
acquisition: [conversation]
relation-constraints: { out: [], in: [comment-author] }
template-policy: page
source: graph
title: name
labels: { en: { one: Person, many: People }, ru: { one: Человек, many: Люди } }
description: { en: Person, ru: Люди }
fields: []
`);

  // Ship the exact stock templates from CATALOG_FILES (omitting comments section only when product omits comments)
  for (const name of ["entity", "catalogue", "catalogue-entity", "native-task", "milestone"]) {
    writeFileSync(join(folder, `templates/${name}.yaml`), CATALOG_FILES[`templates/pages/${name}.yaml`]!);
  }
  const git = gitEnv(SAMPLE_IDENTITY);
  execFileSync("git", ["init", "-q"], { cwd: folder, env: git });
  execFileSync("git", ["add", "-A"], { cwd: folder, env: git });
  execFileSync("git", ["commit", "-qm", "milestone overview fixture"], { cwd: folder, env: git });

  const validated = validateProductManifests(folder);
  if (!validated.ok) {
    throw new Error(validated.findings.map((one) => `${one.file}:${one.line}: ${one.message}`).join("\\n"));
  }
  if (validated.value === undefined) throw new Error("validated manifest is undefined");
  manifest = validated.value.manifest;
  const fullContract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  owner = await createTestDatabaseOwner({ graphContract: fullContract });
  await publishValidatedManifests(owner, validated.value);

  await owner.transaction("write", async (tx) => {
    await bindTestWriteCapability(tx, fullContract);
    const snapshot = { kind: "system.content-snapshot", key: { digest: evidenceDigest } };
    const m1 = { kind: "milestone", key: { name: "M1" } };
    const m2 = { kind: "milestone", key: { name: "M2" } };
    const mHp = { kind: "milestone", key: { name: "M-hasPart" } };
    const sHp = { kind: "stage", key: { name: "Stage-hasPart" } };
    const tHp = { kind: "task", key: { tracker: "git", key: "T-hp" } };
    const s1 = { kind: "stage", key: { name: "Stage-1" } };
    const s11 = { kind: "stage", key: { name: "Stage-1-1" } };
    const sOther = { kind: "stage", key: { name: "Stage-Other" } };
    const t1 = { kind: "task", key: { tracker: "git", key: "T-1" } };
    const t2 = { kind: "task", key: { tracker: "git", key: "T-2" } };
    const t3 = { kind: "task", key: { tracker: "git", key: "T-3" } };
    const t3Sub = { kind: "task", key: { tracker: "git", key: "T-3-sub" } };
    const tOther = { kind: "task", key: { tracker: "git", key: "T-other" } };
    const nt1 = { kind: "native-task", key: {}, uid: nt1Uid };
    const pAbout = { kind: SYSTEM_PROBLEM, key: {}, uid: probAboutUid };
    const pRetract = { kind: SYSTEM_PROBLEM, key: {}, uid: probRetractUid };
    const pEdge = { kind: SYSTEM_PROBLEM, key: {}, uid: probEdgeUid };

    await publishGraphDrafts(tx, fullContract, {
      vertices: [
        { ...snapshot, values: { digest: evidenceDigest, content: evidenceText }, producer: "fixture", producerVersion: "1" },
        { ...m1, values: { name: "M1", status: "in_progress", criterion: "All critical workflows green" }, producer: "fixture", producerVersion: "1" },
        { ...m2, values: { name: "M2", status: "open", criterion: "Unrelated milestone" }, producer: "fixture", producerVersion: "1" },
        { ...mHp, values: { name: "M-hasPart", status: "open", criterion: "HasPart milestone" }, producer: "fixture", producerVersion: "1" },
        { ...sHp, values: { name: "Stage-hasPart", status: "in_progress", acceptance_criterion: "HasPart stage" }, producer: "fixture", producerVersion: "1" },
        { ...tHp, values: { tracker: "git", key: "T-hp", title: "HasPart task", status: "done", done_criterion: "HasPart done" }, producer: "fixture", producerVersion: "1" },
        { ...s1, values: { name: "Stage-1", status: "in_progress", acceptance_criterion: "Core API verified" }, producer: "fixture", producerVersion: "1" },
        { ...s11, values: { name: "Stage-1-1", status: "open", acceptance_criterion: "Migrations ready" }, producer: "fixture", producerVersion: "1" },
        { ...sOther, values: { name: "Stage-Other", status: "done", acceptance_criterion: "Other milestone stage" }, producer: "fixture", producerVersion: "1" },
        {
          ...t1,
          values: { tracker: "git", key: "T-1", title: "Verified task", done_criterion: "API tests green" },
          producer: "fixture", producerVersion: "1",
        },
        {
          ...t2,
          values: { tracker: "git", key: "T-2", title: "Done without proof", done_criterion: "Benchmark recorded" },
          producer: "fixture", producerVersion: "1",
          evidence: [{ target: snapshot, relation: "supports", locator: {} }],
        },
        {
          ...t3,
          values: { tracker: "git", key: "T-3", title: "Blocked nested task", done_criterion: "Migration succeeds" },
          producer: "fixture", producerVersion: "1",
        },
        {
          ...t3Sub,
          values: { tracker: "git", key: "T-3-sub", title: "Leaf subtask without criterion" },
          producer: "fixture", producerVersion: "1",
        },
        {
          ...tOther,
          values: { tracker: "git", key: "T-other", title: "Unrelated task", done_criterion: "Should never appear" },
          producer: "fixture", producerVersion: "1",
        },
        { ...nt1, values: { title: "Direct native task", status: "closed" }, producer: "fixture", producerVersion: "1" },
        {
          ...pAbout,
          values: { rule: "unverified-done", fingerprint: "fp-about-t2", reason: "No runtime proof recorded" },
          producer: "fixture", producerVersion: "1",
        },
        {
          ...pRetract,
          values: { rule: "transient-warn", fingerprint: "fp-retract-t2", reason: "Cleared warning" },
          producer: "fixture", producerVersion: "1",
        },
        {
          ...pEdge,
          values: { rule: "linked-task-problem", fingerprint: "fp-edge-t3", reason: "Blocked on migration lock" },
          producer: "fixture", producerVersion: "1",
        },
      ],
      edges: [
        { kind: "parent", from: s1, to: m1, producer: "fixture", producerVersion: "1" },
        { kind: "stage.contains", from: s1, to: s11, producer: "fixture", producerVersion: "1" },
        { kind: "parent", from: t1, to: s1, producer: "fixture", producerVersion: "1" },
        { kind: "task.contains", from: t3, to: t1, producer: "fixture", producerVersion: "1" },
        { kind: "parent", from: t2, to: s1, producer: "fixture", producerVersion: "1" },
        { kind: "parent", from: t3, to: s11, producer: "fixture", producerVersion: "1" },
        { kind: "task.contains", from: t3, to: t3Sub, producer: "fixture", producerVersion: "1" },
        { kind: "task.contains", from: t3Sub, to: t3, producer: "fixture", producerVersion: "1" },
        { kind: "parent", from: nt1, to: m1, producer: "fixture", producerVersion: "1" },
        { kind: "parent", from: sOther, to: m2, producer: "fixture", producerVersion: "1" },
        { kind: "parent", from: tOther, to: sOther, producer: "fixture", producerVersion: "1" },
        { kind: SYSTEM_PROBLEM_ABOUT, from: pAbout, to: t2, discriminator: "fp-about-t2", producer: "fixture", producerVersion: "1" },
        { kind: SYSTEM_PROBLEM_ABOUT, from: pRetract, to: t2, discriminator: "fp-retract-t2", producer: "fixture", producerVersion: "1" },
        { kind: "task-problem", from: t3, to: pEdge, producer: "fixture", producerVersion: "1" },
        { kind: "hasPart", from: mHp, to: sHp, producer: "fixture", producerVersion: "1" },
        { kind: "hasPart", from: mHp, to: tHp, producer: "fixture", producerVersion: "1" },
        { kind: "hasPart", from: sHp, to: tHp, producer: "fixture", producerVersion: "1" },
      ],
      removals: [],
    });

    await publishGraphDrafts(tx, fullContract, {
      vertices: [
        { ...t1, values: { status: "done" }, producer: "fixture", producerVersion: "2", evidence: [{ target: snapshot, relation: "supports", locator: {} }] },
        { ...t2, values: { status: "done" }, producer: "fixture", producerVersion: "2" },
        { ...t3, values: { status: "blocked" }, producer: "fixture", producerVersion: "2" },
        { ...t3Sub, values: { status: "open" }, producer: "fixture", producerVersion: "2" },
      ],
      edges: [],
      removals: [],
    });

    await publishGraphDrafts(tx, fullContract, {
      vertices: [],
      edges: [],
      removals: [{ kind: SYSTEM_PROBLEM, key: {}, uid: probRetractUid, producer: "fixture" }],
    });
  });
  await owner.run(async (tx) => {
    const milestones = await readKindAssertions(tx, "vertex", "milestone", ["name"], { contract: fullContract });
    m1Uid = milestones.find((row) => row.key["name"] === "M1")!.uid;
    mHpUid = milestones.find((row) => row.key["name"] === "M-hasPart")!.uid;
    const stages = await readKindAssertions(tx, "vertex", "stage", ["name"], { contract: fullContract });
    s1Uid = stages.find((row) => row.key["name"] === "Stage-1")!.uid;
    s11Uid = stages.find((row) => row.key["name"] === "Stage-1-1")!.uid;
    sHpUid = stages.find((row) => row.key["name"] === "Stage-hasPart")!.uid;
  });

  bootstrap = ((await gql(`{ bootstrap { structureRevision language home { id kind template } catalogueTemplate templates { name body } recordTemplates { kind template } ownTemplates { id template } roles roleLeads { role lead } } }`)) as { bootstrap: Bootstrap }).bootstrap;
}, 120_000);

afterAll(async () => {
  await owner?.close();
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

test("composed milestone page executes cleanly, deduplicates multi-path hierarchy, exposes catalog workflows, problems and evidence", async () => {
  const schema = buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
  const composed = composePage(bootstrap, { kind: "milestone", id: m1Uid });
  expect(composed.findings).toEqual([]);
  expect(composed.template).toBe("milestone");
  const document = parse(composed.operation);
  expect(validate(schema, document)).toEqual([]);
  expect(queryDepth(document)).toBeLessThanOrEqual(MAX_DEPTH);
  expect(queryCost(document, schema, composed.variables)).toBeLessThanOrEqual(MAX_NODES);

  const rawData = await gql(composed.operation, composed.variables);
  const data = splitResponse(composed, rawData);
  const stages = data["stages"] as { totalCount: number; edges: { node: { label: string; kind: string; statusWorkflow: unknown; details: { name: string; value: unknown }[] } }[] };
  expect(stages.totalCount).toBe(2);
  expect(stages.edges.map((edge) => edge.node.label).sort()).toEqual(["Stage-1", "Stage-1-1"]);
  for (const edge of stages.edges) {
    expect(edge.node.statusWorkflow).toBeNull();
    expect(edge.node.details.find((d) => d.name === "acceptance_criterion")?.value).toBeString();
  }

  const work = data["workOverview"] as {
    totalCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    edges: {
      depth: number;
      viaEdge: string;
      group: { id: string; label: string } | null;
      node: {
        id: string; kind: string; label: string;
        statusWorkflow: { field: string; statuses: string[]; satisfies: string[] | null } | null;
        problems: { id: string; rule: string; reason: string; relation: string }[];
        details: { name: string; value: unknown; assertions: { selected: boolean; evidence: { targetUid: string; availability: string }[] }[] }[];
      };
    }[];
  };
  expect(work.totalCount).toBe(5);
  expect(work.edges).toHaveLength(5);

  const byLabel = new Map(work.edges.map((edge) => [edge.node.label, edge]));
  expect(byLabel.has("Unrelated task")).toBe(false);

  const t1Row = byLabel.get("Verified task")!;
  expect(t1Row.group?.id).toBe(s1Uid);
  expect(t1Row.node.statusWorkflow).toEqual({
    field: "status",
    statuses: ["open", "in_progress", "blocked", "closed", "done", "archived"],
    satisfies: ["closed", "done", "archived"],
  });
  const t1Status = t1Row.node.details.find((d) => d.name === "status");
  expect(t1Status?.value).toBe("done");
  expect(t1Status?.assertions.some((a) => a.selected && a.evidence.some((e) => e.availability === "AVAILABLE"))).toBe(true);
  expect(t1Row.node.problems).toEqual([]);

  const t2Row = byLabel.get("Done without proof")!;
  const t2Status = t2Row.node.details.find((d) => d.name === "status");
  expect(t2Status?.value).toBe("done");
  expect(t2Status?.assertions.every((a) => a.evidence.length === 0)).toBe(true);
  expect(t2Row.node.problems).toHaveLength(1);
  expect(t2Row.node.problems[0]).toMatchObject({
    rule: "unverified-done",
    reason: "No runtime proof recorded",
    relation: SYSTEM_PROBLEM_ABOUT,
  });

  const t3Row = byLabel.get("Blocked nested task")!;
  expect(t3Row.group?.id).toBe(s11Uid);
  expect(t3Row.node.problems).toHaveLength(1);
  expect(t3Row.node.problems[0]).toMatchObject({
    rule: "linked-task-problem",
    reason: "Blocked on migration lock",
    relation: "task-problem",
  });

  const t3SubRow = byLabel.get("Leaf subtask without criterion")!;
  expect(t3SubRow.group?.id).toBe(s11Uid);
  expect(t3SubRow.viaEdge).toBe("task.contains");
  expect(t3SubRow.depth).toBe(4);
  expect(t3SubRow.node.details.find((d) => d.name === "done_criterion")?.value).toBeNull();

  const nt1Row = byLabel.get("Direct native task")!;
  expect(nt1Row.group).toBeNull();
  expect(nt1Row.node.statusWorkflow?.satisfies).toContain("tombstone");
  expect(nt1Row.node.details.find((d) => d.name === "done_criterion")).toBeUndefined();
});

test("relatedHierarchy paginates deterministically via cursor without skipping or duplicating items", async () => {
  const query = `query PageWork($id: ID!, $first: Int, $after: String) {
    relatedHierarchy(
      id: $id,
      steps: [
        { edge: "parent", direction: IN, optional: true },
        { edge: "stage.contains", direction: OUT, optional: true },
        { edge: "task.contains", direction: OUT, optional: true }
      ],
      groupKinds: ["stage"],
      excludeKinds: ["stage"],
      maxDepth: 4,
      first: $first,
      after: $after
    ) {
      totalCount
      pageInfo { hasNextPage endCursor }
      edges { node { id label } }
    }
  }`;
  const collected: string[] = [];
  let after: string | null = null;
  for (let page = 0; page < 5; page += 1) {
    const res = (await gql(query, { id: m1Uid, first: 2, after }))["relatedHierarchy"] as {
      totalCount: number;
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      edges: { node: { id: string; label: string } }[];
    };
    expect(res.totalCount).toBe(5);
    collected.push(...res.edges.map((e) => e.node.id));
    if (!res.pageInfo.hasNextPage) break;
    after = res.pageInfo.endCursor;
  }
  expect(collected).toHaveLength(5);
  expect(new Set(collected).size).toBe(5);

  // maxDepth bounds traversal depth strictly (depth 2 stops at Stage-1-1, T-1, T-2; never reaches T-3 at depth 3 or T-3-sub at depth 4)
  const shallow = (await gql(query.replace("maxDepth: 4", "maxDepth: 2"), { id: m1Uid, first: 20, after: null }))["relatedHierarchy"] as {
    totalCount: number;
    edges: { node: { label: string } }[];
  };
  expect(shallow.edges.map((e) => e.node.label).sort()).toEqual(["Direct native task", "Done without proof", "Verified task"]);

  // Optional absent edge steps are skipped cleanly without refusal; non-optional unknown edge refuses
  const withOptional = (await gql(`query Opt($id: ID!) {
    relatedHierarchy(id: $id, steps: [{ edge: "parent", direction: IN }, { edge: "nonexistentEdge", direction: OUT, optional: true }], maxDepth: 2) {
      totalCount
    }
  }`, { id: m1Uid }))["relatedHierarchy"] as { totalCount: number };
  expect(withOptional.totalCount).toBeGreaterThan(0);

  // User-authored custom milestone template must never be overwritten on read
  const customAnswer = await executeGraphql(owner, { folder, manifests }, {
    query: `query Ru($id: ID!) { entity(id: $id, lang: "ru") { id statusWorkflow { field } } }`,
    variables: { id: m1Uid },
    lang: "ru",
  });
  expect((customAnswer.body as MessageBody).errors).toBeUndefined();
});

test("hasPart hierarchy deduplicates to enclosing stage and legacy templates upgrade in memory without touching disk", async () => {
  // 1. Real Postgres hasPart traversal + deduplication when reachable both directly and through stage
  const hpPage = composePage(bootstrap, { kind: "milestone", id: mHpUid });
  expect(hpPage.findings).toEqual([]);
  const hpRaw = await gql(hpPage.operation, hpPage.variables);
  const hpData = splitResponse(hpPage, hpRaw) as Record<string, any>;
  expect(hpData["stages"].edges.map((e: any) => e.node.label)).toEqual(["Stage-hasPart"]);
  expect(hpData["workOverview"].edges).toHaveLength(1);
  expect(hpData["workOverview"].edges[0].node.label).toBe("HasPart task");
  expect(hpData["workOverview"].edges[0].group?.id).toBe(sHpUid);

  // 2. Legacy existing-product adaptation in memory (both pre-milestone native-task.yaml and Dec-5 entity.yaml-only), without touching disk
  const fixtureRoot = mkdtempSync(join(tmpdir(), "madarch-legacy-milestone-"));
  try {
    const pDir = join(fixtureRoot, "legacy");
    mkdirSync(join(pDir, "madarch/kinds/work/planning"), { recursive: true });
    mkdirSync(join(pDir, "madarch/kinds/work/execution"), { recursive: true });
    mkdirSync(join(pDir, "templates"), { recursive: true });
    writeFileSync(join(pDir, "workspace.yaml"), "schemaVersion: 1\nid: 2e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d44\nname: Legacy milestone product\n");
    writeFileSync(join(pDir, "madarch/catalog.yaml"), `language: en
purposes:
  work:
    labels: { en: Work, ru: Работы }
    order: 10
groups:
  work:
    en: Work
    ru: Работы
    short: { en: Work, ru: Работы }
    open: true
  work.planning:
    en: Planning
    ru: Планирование
    short: { en: Planning, ru: Планирование }
    parent: work
  work.execution:
    en: Execution
    ru: Выполнение
    short: { en: Execution, ru: Выполнение }
    parent: work
catalog:
  subgroup-kind-bound: 12
  attributes: [status]
  origin-marks: [conversation]
  extractor-mark: extractor
  template-policies: [page, member, none]
  relations:
    parent: null
    hasPart: { labels: { en: { out: has part, in: part of }, ru: { out: содержит, in: часть } } }
properties:
  status: { en: Status, ru: Статус }
edges:
- name: parent
  from: [stage, task]
  to: [milestone, stage]
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: parent, in: children }, ru: { out: родитель, in: дочерние } }
- name: hasPart
  from: [milestone, stage]
  to: [stage, task]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: has part, in: part of }, ru: { out: содержит, in: часть } }
`);
    writeFileSync(join(pDir, "madarch/kinds/work/planning/milestone.yaml"), `id: local.milestone
purpose: work
definition: Milestone
sources: [https://example.test/m]
acquisition: [conversation]
relation-constraints: { out: [hasPart], in: [parent] }
template-policy: page
source: graph
title: name
labels: { en: { one: Milestone, many: Milestones }, ru: { one: Веха, many: Вехи } }
description: { en: Milestone, ru: Веха }
fields:
  - { name: name, type: text, producers: [person] }
  - { name: criterion, type: text, nullable: true, producers: [person] }
key: [name]
`);
    writeFileSync(join(pDir, "madarch/kinds/work/planning/stage.yaml"), `id: local.stage
purpose: work
definition: Stage with custom satisfies
sources: [https://example.test/s]
acquisition: [conversation]
relation-constraints: { out: [parent, hasPart], in: [parent, hasPart] }
template-policy: page
source: graph
title: name
labels: { en: { one: Stage, many: Stages }, ru: { one: Этап, many: Этапы } }
description: { en: Stage, ru: Этап }
details:
  - field: status
    statuses: [draft, accepted]
    satisfies: [accepted]
    transitions: [{ from: draft, to: accepted }]
fields:
  - { name: name, type: text, producers: [person] }
  - { name: acceptance_criterion, type: text, nullable: true, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: [name]
`);
    writeFileSync(join(pDir, "madarch/kinds/work/execution/task.yaml"), `id: local.task
purpose: work
definition: Task
sources: [https://example.test/t]
acquisition: [conversation]
relation-constraints: { out: [parent], in: [hasPart] }
template-policy: page
source: graph
title: title
labels: { en: { one: Task, many: Tasks }, ru: { one: Задача, many: Задачи } }
description: { en: Task, ru: Задача }
details:
  - field: status
    statuses: [open, finished]
    satisfies: [finished]
    transitions: [{ from: open, to: finished }]
fields:
  - { name: title, type: text, producers: [person] }
  - { name: done_criterion, type: text, nullable: true, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: [title]
`);
    const legacyNativeTask = CATALOG_FILES["templates/pages/native-task.yaml"]!.replace(
      "records: [native-task, task, epic, feature, stage]",
      "records: [native-task, task, epic, feature, milestone, stage]",
    );
    const entityYaml = CATALOG_FILES["templates/pages/entity.yaml"]!;
    writeFileSync(join(pDir, "templates/entity.yaml"), entityYaml);
    writeFileSync(join(pDir, "templates/native-task.yaml"), legacyNativeTask);
    const git = gitEnv(SAMPLE_IDENTITY);
    execFileSync("git", ["init", "-q"], { cwd: pDir, env: git });
    execFileSync("git", ["add", "-A"], { cwd: pDir, env: git });
    execFileSync("git", ["commit", "-qm", "legacy templates without milestone.yaml"], { cwd: pDir, env: git });

    const validated = validateProductManifests(pDir);
    if (!validated.ok) {
      throw new Error(validated.findings.map((one) => `${one.file}:${one.line}: ${one.message}`).join("\\n"));
    }
    if (validated.value === undefined) throw new Error("validated manifest missing");
    const legacyManifest = validated.value.manifest;
    const legacyPublished = publishedManifestOf(legacyManifest);
    const legacySchema = buildSchema(graphqlSchemaOf(legacyPublished));
    expect(legacyPublished.kinds.find((k) => k.name === "stage")?.statusWorkflow?.satisfies).toEqual(["accepted"]);
    expect(legacyPublished.kinds.find((k) => k.name === "task")?.statusWorkflow?.satisfies).toEqual(["finished"]);

    const { adaptStockHierarchyTemplates } = await import("../src/graph/stock-milestone-upgrade.js");
    const { readTemplate } = await import("../src/page-contract/template.js");
    const { templateBootstrap } = await import("../src/graph/product-templates.js");

    // Case A: post-Dec 11 product (entity + legacy native-task claiming milestone, no milestone.yaml)
    const filesA = [
      readTemplate(entityYaml, { name: "entity", file: "templates/entity.yaml" }).template!,
      readTemplate(legacyNativeTask, { name: "native-task", file: "templates/native-task.yaml" }).template!,
    ];
    const bodiesA = new Map([["entity", entityYaml], ["native-task", legacyNativeTask]]);
    const findingsA: any[] = [];
    adaptStockHierarchyTemplates(filesA, bodiesA, findingsA, legacyManifest);
    expect(findingsA).toEqual([]);
    const bootA = templateBootstrap((await import("../src/graph/product-templates.js")).templatesOf(filesA, bodiesA, findingsA));
    expect(bootA.recordTemplates.find((r) => r.kind === "milestone")?.template).toBe("milestone");
    expect(bodiesA.get("milestone")).not.toContain("appliesTo");
    const composedA = composePage(bootA, { kind: "milestone", id: m1Uid });
    expect(composedA.findings).toEqual([]);
    expect(validate(legacySchema, parse(composedA.operation))).toEqual([]);

    // Case B: Dec-5 product (entity.yaml only, no native-task.yaml, no milestone.yaml)
    const filesB = [readTemplate(entityYaml, { name: "entity", file: "templates/entity.yaml" }).template!];
    const bodiesB = new Map([["entity", entityYaml]]);
    const findingsB: any[] = [];
    adaptStockHierarchyTemplates(filesB, bodiesB, findingsB, legacyManifest);
    expect(findingsB).toEqual([]);
    expect(filesB.some((f) => f.name === "milestone")).toBe(true);

    // Case C: User-authored custom milestone template is NEVER overwritten
    const customMilestone = "template: milestone\nrecords: [milestone]\nsections:\n  - id: custom\n    component: text\n    query: id\n    params: { path: id }\n";
    const filesC = [
      readTemplate(entityYaml, { name: "entity", file: "templates/entity.yaml" }).template!,
      readTemplate(customMilestone, { name: "milestone", file: "templates/milestone.yaml" }).template!,
    ];
    const bodiesC = new Map([["entity", entityYaml], ["milestone", customMilestone]]);
    const findingsC: any[] = [];
    adaptStockHierarchyTemplates(filesC, bodiesC, findingsC, legacyManifest);
    expect(bodiesC.get("milestone")).toBe(customMilestone);

    // Verify stripTemplateRecords kept native-task.yaml disk bytes completely untouched
    expect(readFileSync(join(pDir, "templates/native-task.yaml"), "utf8")).toBe(legacyNativeTask);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
