import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseOwner, OuterTransaction } from "../src/adapters/database-owner.js";
import { validateProductManifests, publishValidatedManifests } from "../src/graph/manifest-publication.js";
import { graphContractOf } from "../src/fill/stages/plugin-contract.js";
import { withManifestContract } from "../src/graph/manifest-contract.js";
import { withAssertionContract, SYSTEM_PROBLEM } from "../src/graph/system-contract.js";
import { activateGraphProducer, bindGraphProducer } from "../src/graph/producer-binding.js";
import { registerSystemSource } from "../src/graph/system-installation.js";
import { startupBinding } from "../src/graph/manifest-publication.js";
import { resolveDuplicate } from "../src/graph/merges.js";
import { readKindAssertions } from "../src/graph/records.js";
import { publishGraphDrafts } from "../src/graph/write.js";
import { executeGraphql, type MessageBody } from "../src/graph/graphql-execute.js";
import { composePage, splitResponse, type Bootstrap } from "../src/page-contract/index.js";
import { CATALOG_FILES } from "../src/knowledge/catalog-assets.js";
import { newUid } from "../src/graph/uid.js";
import { SQL_TRANSACTION_KINDS, type SqlExecutor } from "../src/sql-driver.js";
import { createTestDatabaseOwner } from "./test-database.js";
import { bindTestWriteCapability } from "./write-capability-fixture.js";
import { gitEnv } from "./git-env.js";
import { SAMPLE_IDENTITY } from "./knowledge-fixture.js";

interface PlanNode {
  readonly "Node Type"?: string;
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly Plans?: readonly PlanNode[];
}

function edgeSeqScans(plan: PlanNode): PlanNode[] {
  const hits: PlanNode[] = [];
  if (plan["Node Type"] === "Seq Scan" && plan["Relation Name"] === "edge" && (plan as { Alias?: string }).Alias !== "subject") hits.push(plan);
  for (const child of plan.Plans ?? []) hits.push(...edgeSeqScans(child));
  return hits;
}

function wrapOwnerWithSpy(base: DatabaseOwner): {
  readonly owner: DatabaseOwner;
  readonly recorded: { sql: string; values?: readonly unknown[] }[];
  start: () => void;
  stop: () => void;
} {
  const recorded: { sql: string; values?: readonly unknown[] }[] = [];
  let active = false;
  const wrapExec = (exec: SqlExecutor): SqlExecutor => {
    const query = exec.query.bind(exec);
    return Object.assign(exec, {
      query: async <Row extends Record<string, unknown>>(sql: string, values?: readonly unknown[]): Promise<{ rows: Row[] }> => {
        if (active) recorded.push({ sql, values });
        return await query<Row>(sql, values);
      },
    });
  };
  const owner = {
    transaction: async <T>(kind: typeof SQL_TRANSACTION_KINDS[keyof typeof SQL_TRANSACTION_KINDS], work: (tx: OuterTransaction) => Promise<T>) =>
      await base.transaction(kind, async (tx) => await work(wrapExec(tx) as OuterTransaction)),
    run: async <T>(work: (tx: SqlExecutor) => Promise<T>) =>
      await base.run(async (tx) => await work(wrapExec(tx))),
    close: async () => await base.close(),
  } as unknown as DatabaseOwner;
  return {
    owner,
    recorded,
    start: () => { recorded.length = 0; active = true; },
    stop: () => { active = false; },
  };
}

let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "madarch-milestone-traversal-"));
});

afterAll(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

test("merged graph traversal and entityProblems coalesce walks, avoid graph_effective_edges, and use edge index scans", async () => {
  const folder = join(root, "merged-product");
  mkdirSync(join(folder, "madarch/kinds/work/planning"), { recursive: true });
  mkdirSync(join(folder, "madarch/kinds/work/execution"), { recursive: true });
  mkdirSync(join(folder, "templates"), { recursive: true });
  writeFileSync(join(folder, "workspace.yaml"), "schemaVersion: 1\nid: 4e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d66\nname: Merge Traversal Product\n");
  writeFileSync(join(folder, "madarch/catalog.yaml"), `language: en
purposes:
  work: { labels: { en: Work, ru: Работы }, order: 10 }
groups:
  work: { en: Work, ru: Работы, short: { en: Work, ru: Работы }, open: true }
  work.planning: { en: Planning, ru: Планирование, short: { en: Planning, ru: Планирование }, parent: work }
  work.execution: { en: Execution, ru: Выполнение, short: { en: Execution, ru: Выполнение }, parent: work }
catalog:
  subgroup-kind-bound: 12
  attributes: [status]
  origin-marks: [conversation]
  extractor-mark: extractor
  template-policies: [page, member, none]
  relations:
    parent: null
    task.contains: null
    task-problem: null
    relates: null
properties:
  status: { en: Status, ru: Статус }
edges:
- name: parent
  from: [milestone, stage, task]
  to: [milestone, stage, task]
  behaviour: hierarchy
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: parent, in: children }, ru: { out: родитель, in: дочерние } }
- name: task.contains
  from: [task]
  to: [task]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: contains task, in: part of task }, ru: { out: содержит, in: часть } }
- name: task-problem
  from: [task]
  to: [system.problem]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: addresses, in: addressed by }, ru: { out: адресует, in: адресуется } }
- name: relates
  from: [stage, task]
  to: [milestone]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: relates to, in: related by }, ru: { out: связано с, in: связано } }
`);
  writeFileSync(join(folder, "madarch/kinds/work/planning/milestone.yaml"), `id: local.milestone
purpose: work
definition: Milestone
sources: [https://example.test/m]
acquisition: [conversation]
relation-constraints: { out: [], in: [parent, relates] }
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
  writeFileSync(join(folder, "madarch/kinds/work/planning/stage.yaml"), `id: local.stage
purpose: work
definition: Stage
sources: [https://example.test/s]
acquisition: [conversation]
relation-constraints: { out: [parent, relates], in: [parent] }
template-policy: page
source: graph
title: name
labels: { en: { one: Stage, many: Stages }, ru: { one: Этап, many: Этапы } }
description: { en: Stage, ru: Этап }
fields:
  - { name: name, type: text, producers: [person] }
  - { name: synonyms, type: json, schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: array, items: { type: string } }, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: [name]
`);
  writeFileSync(join(folder, "madarch/kinds/work/execution/task.yaml"), `id: local.task
purpose: work
definition: Task
sources: [https://example.test/t]
acquisition: [conversation]
relation-constraints: { out: [parent, task.contains, task-problem, relates], in: [parent, task.contains] }
template-policy: page
source: graph
title: title
labels: { en: { one: Task, many: Tasks }, ru: { one: Задача, many: Задачи } }
description: { en: Task, ru: Задача }
details:
  - field: status
    statuses: [open, done]
    satisfies: [done]
    transitions: [{ from: open, to: done }]
fields:
  - { name: key, type: text, producers: [person] }
  - { name: title, type: text, producers: [person] }
  - { name: synonyms, type: json, schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: array, items: { type: string } }, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: [key]
`);
  for (const name of ["entity", "catalogue", "catalogue-entity", "native-task", "milestone"]) {
    writeFileSync(join(folder, `templates/${name}.yaml`), CATALOG_FILES[`templates/pages/${name}.yaml`]!);
  }
  const git = gitEnv(SAMPLE_IDENTITY);
  execFileSync("git", ["init", "-q"], { cwd: folder, env: git });
  execFileSync("git", ["add", "-A"], { cwd: folder, env: git });
  execFileSync("git", ["commit", "-qm", "merge product"], { cwd: folder, env: git });

  const validated = validateProductManifests(folder);
  if (!validated.ok) throw new Error("merge product manifest invalid: " + validated.findings.map(f => `${f.file}:${f.line}: ${f.message}`).join("; "));
  if (validated.value === undefined) throw new Error("missing validated manifest");
  const manifest = validated.value.manifest;
  const contract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  const baseOwner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(baseOwner, validated.value);
    const scope = await baseOwner.transaction(SQL_TRANSACTION_KINDS.write, async (tx) => (await startupBinding(tx, contract, "fixture")).binding.productUid);
    const source = await registerSystemSource(baseOwner, contract, { type: "plugin", installationKey: "merge-traversal", scope, version: "1" });
    const mergeBinding = bindGraphProducer(baseOwner, contract, {
      principal: source.principal,
      vertices: { stage: ["name", "synonyms"], task: ["title", "synonyms", "status"], "system.content-snapshot": ["digest", "content"] },
      edges: { parent: [], "task.contains": [], "task-problem": [], relates: [] },
      actions: ["assert", "merge"],
    });

    const evidenceText = "Merge verification log";
    const evidenceDigest = createHash("sha256").update(evidenceText).digest("hex");
    const snapRef = { kind: "system.content-snapshot", key: { digest: evidenceDigest } };
    const mTarget = { kind: "milestone", key: { name: "M-target" } };
    const sCanon = { kind: "stage", key: { name: "S-canon" } };
    const sDup = { kind: "stage", key: { name: "S-dup" } };
    const tCanon = { kind: "task", key: { key: "T-canon" } };
    const tDup = { kind: "task", key: { key: "T-dup" } };
    const tSub = { kind: "task", key: { key: "T-sub" } };
    const pMerged = { kind: SYSTEM_PROBLEM, key: {}, uid: newUid() };

    const noiseVertices = Array.from({ length: 12 }, (_, i) => ({
      kind: "task", key: { key: `NOISE-${i}` }, values: { key: `NOISE-${i}`, title: `Noise ${i}`, synonyms: [], status: "open" }, producer: "fixture", producerVersion: "1",
    }));
    const mOther = { kind: "milestone", key: { name: "M-other" } };
    const noiseEdges = [
      ...noiseVertices.map((v) => ({ kind: "parent", from: v, to: mOther, producer: "fixture", producerVersion: "1" })),
      ...Array.from({ length: 100 }, (_, i) => ({
        kind: "task.contains",
        from: noiseVertices[i % noiseVertices.length]!,
        to: noiseVertices[(i + 1 + Math.floor(i / noiseVertices.length)) % noiseVertices.length]!,
        producer: "fixture",
        producerVersion: "1",
      })).filter((e) => e.from !== e.to),
    ];

    await baseOwner.transaction(SQL_TRANSACTION_KINDS.write, async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { ...snapRef, values: { digest: evidenceDigest, content: evidenceText }, producer: "fixture", producerVersion: "1" },
          { ...mTarget, values: { name: "M-target", criterion: "Merged works green" }, producer: "fixture", producerVersion: "1" },
          { ...mOther, values: { name: "M-other" }, producer: "fixture", producerVersion: "1" },
          { ...sCanon, values: { name: "S-canon", synonyms: ["S-alias"], status: "open" }, producer: "fixture", producerVersion: "1" },
          { ...tCanon, values: { key: "T-canon", title: "Merged task (draft)", synonyms: ["T-alias"], status: "open" }, producer: "fixture", producerVersion: "1" },
          { ...tSub, values: { key: "T-sub", title: "Subtask under merged", synonyms: [], status: "open" }, producer: "fixture", producerVersion: "1" },
          { ...pMerged, values: { rule: "merged-problem", fingerprint: "fp-merged", reason: "Problem on duplicate member" }, producer: "fixture", producerVersion: "1" },
          ...noiseVertices,
        ],
        edges: [],
        removals: [],
      });
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { ...sDup, values: { name: "S-dup", synonyms: ["S-alias"], status: "open" }, producer: "fixture", producerVersion: "1" },
          { ...tDup, values: { key: "T-dup", title: "Duplicate task", synonyms: ["T-alias"], status: "open" }, producer: "fixture", producerVersion: "1" },
        ],
        edges: [
          { kind: "parent", from: sDup, to: mTarget, producer: "fixture", producerVersion: "1" },
          { kind: "parent", from: tDup, to: sDup, producer: "fixture", producerVersion: "1" },
          { kind: "task.contains", from: tDup, to: tSub, producer: "fixture", producerVersion: "1" },
          { kind: "task-problem", from: tDup, to: pMerged, producer: "fixture", producerVersion: "1" },
          { kind: "relates", from: sCanon, to: mOther, producer: "fixture", producerVersion: "1" },
          { kind: "relates", from: sDup, to: mOther, producer: "fixture", producerVersion: "1" },
          { kind: "relates", from: tCanon, to: mOther, producer: "fixture", producerVersion: "1" },
          { kind: "relates", from: tDup, to: mOther, producer: "fixture", producerVersion: "1" },
          ...noiseEdges,
        ],
        removals: [],
      });
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { ...tCanon, values: { key: "T-canon", title: "Merged task", synonyms: ["T-alias"], status: "done" }, producer: "fixture", producerVersion: "1" },
        ],
        edges: [],
        removals: [],
      });
    });

    const stageRows = await baseOwner.run((tx) => readKindAssertions(tx, "vertex", "stage", ["name"], { contract }));
    const taskRows = await baseOwner.run((tx) => readKindAssertions(tx, "vertex", "task", ["key"], { contract }));
    const mTargetUid = (await baseOwner.run((tx) => readKindAssertions(tx, "vertex", "milestone", ["name"], { contract }))).find((r) => r.key["name"] === "M-target")!.uid;
    const sCanonRow = stageRows.find((r) => r.key["name"] === "S-canon")!;
    const sDupRow = stageRows.find((r) => r.key["name"] === "S-dup")!;
    const tCanonRow = taskRows.find((r) => r.key["key"] === "T-canon")!;
    const tDupRow = taskRows.find((r) => r.key["key"] === "T-dup")!;

    await baseOwner.transaction(SQL_TRANSACTION_KINDS.write, async (tx) => {
      await activateGraphProducer(tx, contract, mergeBinding);
      const sMerge = await resolveDuplicate(tx, contract, mergeBinding, {
        members: [
          { kind: "stage", key: {}, uid: sCanonRow.uid },
          { kind: "stage", key: {}, uid: sDupRow.uid },
        ] as unknown as readonly [any, any],
        signals: { kind: "stage", name: "name", synonyms: "synonyms", edges: ["relates"] },
        decision: "sure", reason: "Same stage", evidence: [{ target: snapRef }],
      });
      expect(sMerge.kind).toBe("system.merge");
      const tMerge = await resolveDuplicate(tx, contract, mergeBinding, {
        members: [
          { kind: "task", key: {}, uid: tCanonRow.uid },
          { kind: "task", key: {}, uid: tDupRow.uid },
        ] as unknown as readonly [any, any],
        signals: { kind: "task", name: "title", synonyms: "synonyms", edges: ["relates"] },
        decision: "sure", reason: "Same task", evidence: [{ target: snapRef }],
      });
      expect(tMerge.kind).toBe("system.merge");
    });

    // Update planner stats so PostgreSQL evaluates real index selectivity
    await baseOwner.run(async (tx) => { await tx.query("ANALYZE"); });

    const bootRes = await executeGraphql(baseOwner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: `{ bootstrap { structureRevision language home { id kind template } catalogueTemplate templates { name body } recordTemplates { kind template } ownTemplates { id template } roles roleLeads { role lead } } }`,
    });
    const bootstrap = ((bootRes.body as { data?: Record<string, unknown> }).data as { bootstrap: Bootstrap }).bootstrap;
    const composed = composePage(bootstrap, { kind: "milestone", id: mTargetUid });
    expect(composed.findings).toEqual([]);

    const spy = wrapOwnerWithSpy(baseOwner);
    spy.start();
    const pageRes = await executeGraphql(spy.owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: composed.operation,
      variables: composed.variables,
    });
    const relatedRes = await executeGraphql(spy.owner, { folder, manifests: new Map([["m", manifest]]) }, {
      query: `query($id: ID!) { related(id: $id, edge: "parent", inverse: true, depth: 2) { totalCount edges { node { id label } } } }`,
      variables: { id: mTargetUid },
    });
    spy.stop();

    expect((pageRes.body as MessageBody).errors).toBeUndefined();
    expect((relatedRes.body as MessageBody).errors).toBeUndefined();

    const split = splitResponse(composed, (pageRes.body as { data?: Record<string, unknown> }).data as Record<string, unknown>) as Record<string, any>;
    expect(split["stages"].edges.map((e: any) => e.node.id)).toEqual([sCanonRow.uid]);
    const workEdges = split["workOverview"].edges as { depth: number; group: { id: string } | null; node: { id: string; label: string; entityProblems: { rule: string }[] } }[];
    expect(workEdges.map((e) => e.node.label).sort()).toEqual(["Merged task", "Subtask under merged"]);
    const mergedTaskRow = workEdges.find((e) => e.node.id === tCanonRow.uid)!;
    expect(mergedTaskRow.group?.id).toBe(sCanonRow.uid);
    expect(mergedTaskRow.node.entityProblems.map((p) => p.rule)).toEqual(["merged-problem"]);
    expect((relatedRes.body as { data?: Record<string, unknown> }).data?.["related"]).toMatchObject({ totalCount: 2 });

    // Coalesced traversal: stages + workOverview ran ONE BFS walk (3 hops for depth 1, 2, 3, plus 1 hop for related depth 2),
    // and ZERO queries used graph_effective_edges.
    const hopStatements = spy.recorded.filter((q) => q.sql.includes("WITH step_edges AS"));
    expect(hopStatements.length).toBeLessThanOrEqual(6);
    const problemStatements = spy.recorded.filter((q) => q.sql.includes("AS problem_uid"));
    expect(problemStatements.length).toBeGreaterThan(0);
    for (const stmt of [...hopStatements, ...problemStatements]) {
      expect(stmt.sql).not.toContain("graph_effective_edges");
    }

    // Verify PostgreSQL EXPLAIN plan on the merged graph: no Seq Scan on edge
    await baseOwner.transaction(SQL_TRANSACTION_KINDS.snapshot, async (tx) => {
      for (const stmt of [...hopStatements, ...problemStatements]) {
        const explained = await tx.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${stmt.sql}`,
          stmt.values,
        );
        const plan = explained.rows[0]!["QUERY PLAN"][0]!.Plan;
        expect(edgeSeqScans(plan)).toEqual([]);
      }
    });
  } finally {
    await baseOwner.close();
  }
}, 60_000);
