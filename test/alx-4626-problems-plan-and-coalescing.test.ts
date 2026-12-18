import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareGraphSchema } from "../src/adapters/schemas/graph.js";
import { KnowledgeProduct } from "../src/knowledge/product.js";
import type { DatabaseOwner } from "../src/adapters/database-owner.js";
import { graphContractOf } from "../src/fill/stages/plugin-contract.js";
import { assertionValueTableName } from "../src/graph/contract.js";
import { withManifestContract } from "../src/graph/manifest-contract.js";
import { publishValidatedManifests, validateProductManifests } from "../src/graph/manifest-publication.js";
import type { KindsManifest } from "../src/product/manifest/kinds.js";
import { summarizeEvidenceFindings } from "../src/graph/records.js";
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from "../src/product/store.js";
import type { StartedServer } from "../src/server/http.js";
import { browserFetch } from "./browser-session.js";
import { writeFolderManifest } from "./catalog-folder-fixture.js";
import { gitEnv } from "./git-env.js";
import { SAMPLE_IDENTITY } from "./knowledge-fixture.js";
import { startPreparedServer } from "./prepared-server.js";
import { createTestDatabaseOwner } from "./test-database.js";

const MANIFEST = `kinds:
  product:
    source: graph
    title: title
    key: [slug]
    fields:
      - { name: slug, type: text, producers: [start] }
      - { name: title, type: text, producers: [start] }
  code.repository:
    source: graph
    title: name
    key: [name]
    fields:
      - { name: name, type: text, producers: [agent] }
  code.file:
    source: graph
    title: path
    key: [path]
    fields:
      - { name: path, type: text, producers: [agent] }
  code.symbol:
    source: graph
    title: name
    key: [name]
    fields:
      - { name: name, type: text, producers: [agent] }
      - { name: summary, type: text, nullable: true, producers: [agent] }
  task:
    source: graph
    title: title
    key: [key]
    fields:
      - { name: key, type: text, producers: [agent] }
      - { name: title, type: text, producers: [agent] }
      - { name: description, type: text, nullable: true, producers: [agent] }
      - { name: status, type: text, nullable: true, producers: [agent] }
      - { name: tracker, type: text, producers: [agent] }
edges:
  - name: task-problem
    from: [task]
    to: [system.problem]
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
    labels:
      en: { out: tracks problem, in: tracked by task }
      ru: { out: решает проблему, in: решается задачей }
  - name: file-in-repo
    from: [code.file]
    to: [code.repository]
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
    labels:
      en: { out: in repo, in: contains file }
      ru: { out: в репозитории, in: содержит файл }
semantic-bindings:
  problem-task:
    kind: task
    fields: { title: title, description: description, status: status, tracker: tracker, key: key }
    edges:
      problems: { kind: task-problem, direction: from }
problems:
  rules:
    evidence-applicability:
      predicate: wiki
      kind: bug
      sonar: bug
      severity: major
      section: wiki
      action: none
      label:
        en: Evidence applicability
        ru: Актуальность оснований
`;

type PlanNode = {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly "Actual Loops"?: number;
  readonly Plans?: readonly PlanNode[];
};

function collectPlanNodes(node: PlanNode, out: PlanNode[] = []): PlanNode[] {
  out.push(node);
  for (const child of node.Plans ?? []) collectPlanNodes(child, out);
  return out;
}

const LARGE_TABLES = new Set(["node", "edge", "assertion", "assertion_vertex_subject"]);

describe("ALX-4626: evidence SQL query plan and /api/problems in-flight coalescing", () => {
  let root = "";
  let folder = "";
  let home = "";
  let store = "";
  let owner: DatabaseOwner | undefined;
  let server: StartedServer | undefined;
  let manifest!: KindsManifest;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "madarch-alx-4626-"));
    home = join(root, "products");
    folder = join(home, "alx4626");
    mkdirSync(join(folder, "madarch"), { recursive: true });
    writeFileSync(join(folder, "workspace.yaml"), "schemaVersion: 1\nid: alx4626\nname: alx4626\n");
    writeFolderManifest(folder, MANIFEST);
    const env = gitEnv(SAMPLE_IDENTITY);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder, env });
    execFileSync("git", ["add", "-A"], { cwd: folder, env });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-qm", "seed alx-4626 fixture"], { cwd: folder, env });

    const validation = validateProductManifests(folder);
    if (!validation.ok || validation.value === undefined) {
      throw new Error(`invalid fixture manifest: ${JSON.stringify(validation)}`);
    }
    manifest = validation.value.manifest;
    store = productStoreFolder(folder, knowledgeRootOf(home));
    const contract = withManifestContract(graphContractOf(manifest));
    owner = await createTestDatabaseOwner({ store: storeDatabasePath(store), graphContract: contract });
    await publishValidatedManifests(owner, validation.value);

    // Seed a realistically sized fixture (~1,500 symbols, ~6,000 assertions, ~27,000 edges, 80 files)
    const fileExistsTbl = assertionValueTableName("code.file", "vertex", "$exists");
    const filePathTbl = assertionValueTableName("code.file", "vertex", "path");
    const symExistsTbl = assertionValueTableName("code.symbol", "vertex", "$exists");
    const symNameTbl = assertionValueTableName("code.symbol", "vertex", "name");
    const symSummaryTbl = assertionValueTableName("code.symbol", "vertex", "summary");

    await owner.transaction("write", async (tx) => {
      const { rows: ents } = await tx.query<{ id: string; name: string }>(`SELECT id::text, name FROM entity`);
      const eid = (name: string) => Number(ents.find((e) => e.name === name)!.id);
      const fileEid = eid("code.file");
      const symEid = eid("code.symbol");
      const assertionEid = eid("system.assertion");
      const subjEid = eid("system.assertion-subject");
      const srcEid = eid("system.assertion-source");
      const authEid = eid("system.assertion-author");
      const opEid = eid("system.assertion-operation");
      const evEid = eid("system.assertion-evidence");

      const { rows: existing } = await tx.query<{ eid: string; to_node: string }>(`
        SELECT DISTINCT ON (entity_id) entity_id::text AS eid, to_node::text
        FROM edge WHERE entity_id IN ($1, $2, $3)
      `, [srcEid, authEid, opEid]);
      const sourceNodeId = Number(existing.find((r) => Number(r.eid) === srcEid)!.to_node);
      const authorNodeId = Number(existing.find((r) => Number(r.eid) === authEid)!.to_node);
      const opNodeId = Number(existing.find((r) => Number(r.eid) === opEid)!.to_node);

      const { rows: fileRows } = await tx.query<{ id: string }>(`
        INSERT INTO node (entity_id, uid, key, identity_scope)
        SELECT $1, gen_random_uuid(), jsonb_build_object(\x27path\x27, \x27src/f_\x27 || g || \x27.ts\x27), gen_random_uuid()
        FROM generate_series(1, 80) g
        RETURNING id::text
      `, [fileEid]);
      const minFileId = Number(fileRows[0]!.id);
      const maxFileId = Number(fileRows[fileRows.length - 1]!.id);

      await tx.query(`
        WITH f AS (
          SELECT id AS file_id, key->>\x27path\x27 AS fpath
          FROM node WHERE entity_id = $1 AND id BETWEEN $2 AND $3
        ),
        expanded AS (
          SELECT f.file_id, f.fpath, p.prop, p.idx
          FROM f CROSS JOIN unnest(ARRAY[\x27$exists\x27, \x27path\x27]) WITH ORDINALITY AS p(prop, idx)
        ),
        ins_a AS (
          INSERT INTO node (entity_id, uid, key, identity_scope)
          SELECT $4, gen_random_uuid(), \x27{}\x27::jsonb, gen_random_uuid() FROM expanded RETURNING id
        ),
        paired AS (
          SELECT a.id AS aid, e.file_id, e.fpath, e.prop
          FROM (SELECT id, row_number() OVER (ORDER BY id) AS rn FROM ins_a) a
          JOIN (SELECT file_id, fpath, prop, row_number() OVER (ORDER BY file_id, idx) AS rn FROM expanded) e ON a.rn = e.rn
        ),
        ins_subj AS (
          INSERT INTO edge (uid, entity_id, from_node, to_node, discriminator)
          SELECT gen_random_uuid(), $5, p.aid, p.file_id, \x27\x27 FROM paired p RETURNING id, from_node
        ),
        ins_lin AS (
          INSERT INTO edge (uid, entity_id, from_node, to_node, discriminator)
          SELECT gen_random_uuid(), l.eid, p.aid, l.nid, \x27\x27
          FROM paired p
          CROSS JOIN (VALUES ($6::bigint, $9::bigint), ($7::bigint, $10::bigint), ($8::bigint, $11::bigint)) AS l(eid, nid)
          RETURNING id
        ),
        ins_ass AS (
          INSERT INTO assertion (assertion_id, property, context_id, valid_from, operation)
          SELECT p.aid, p.prop, 1, now() - interval \x272 days\x27, \x27assert\x27 FROM paired p RETURNING assertion_id, property
        ),
        ins_v_exists AS (
          INSERT INTO "${fileExistsTbl}" (assertion_id, value)
          SELECT assertion_id, true FROM ins_ass WHERE property = \x27$exists\x27 RETURNING assertion_id
        ),
        ins_v_path AS (
          INSERT INTO "${filePathTbl}" (assertion_id, value)
          SELECT a.assertion_id, p.fpath FROM ins_ass a JOIN paired p ON p.aid = a.assertion_id WHERE a.property = \x27path\x27 RETURNING assertion_id
        )
        INSERT INTO assertion_vertex_subject (assertion_id, subject_edge_id)
        SELECT s.from_node, s.id FROM ins_subj s
      `, [fileEid, minFileId, maxFileId, assertionEid, subjEid, srcEid, authEid, opEid, sourceNodeId, authorNodeId, opNodeId]);

      await tx.query(`
        WITH ins_syms AS (
          INSERT INTO node (entity_id, uid, key, identity_scope)
          SELECT $1, gen_random_uuid(), jsonb_build_object(\x27name\x27, \x27sym_\x27 || g), gen_random_uuid()
          FROM generate_series(1, 600) g
          RETURNING id AS sym_id, key->>\x27name\x27 AS sname
        ),
        expanded AS (
          SELECT s.sym_id, s.sname, p.idx, p.prop
          FROM ins_syms s CROSS JOIN unnest(ARRAY[\x27$exists\x27, \x27name\x27, \x27summary\x27, \x27summary\x27]) WITH ORDINALITY AS p(prop, idx)
        ),
        ins_a AS (
          INSERT INTO node (entity_id, uid, key, identity_scope)
          SELECT $2, gen_random_uuid(), \x27{}\x27::jsonb, gen_random_uuid() FROM expanded RETURNING id
        ),
        paired AS (
          SELECT a.id AS aid, e.sym_id, e.sname, e.prop, e.idx
          FROM (SELECT id, row_number() OVER (ORDER BY id) AS rn FROM ins_a) a
          JOIN (SELECT sym_id, sname, prop, idx, row_number() OVER (ORDER BY sym_id, idx) AS rn FROM expanded) e ON a.rn = e.rn
        ),
        ins_subj AS (
          INSERT INTO edge (uid, entity_id, from_node, to_node, discriminator)
          SELECT gen_random_uuid(), $3, p.aid, p.sym_id, \x27\x27 FROM paired p RETURNING id, from_node
        ),
        ins_lin AS (
          INSERT INTO edge (uid, entity_id, from_node, to_node, discriminator)
          SELECT gen_random_uuid(), l.eid, p.aid, l.nid, \x27\x27
          FROM paired p
          CROSS JOIN (VALUES ($4::bigint, $7::bigint), ($5::bigint, $8::bigint), ($6::bigint, $9::bigint)) AS l(eid, nid)
          RETURNING id
        ),
        ins_ass AS (
          INSERT INTO assertion (assertion_id, property, context_id, valid_from, operation)
          SELECT p.aid, p.prop, 1, now() - interval \x271 day\x27, \x27assert\x27 FROM paired p RETURNING assertion_id, property
        ),
        ins_v_exists AS (
          INSERT INTO "${symExistsTbl}" (assertion_id, value)
          SELECT assertion_id, true FROM ins_ass WHERE property = \x27$exists\x27 RETURNING assertion_id
        ),
        ins_v_name AS (
          INSERT INTO "${symNameTbl}" (assertion_id, value)
          SELECT a.assertion_id, p.sname FROM ins_ass a JOIN paired p ON p.aid = a.assertion_id WHERE a.property = \x27name\x27 RETURNING assertion_id
        ),
        ins_v_summary AS (
          INSERT INTO "${symSummaryTbl}" (assertion_id, value)
          SELECT assertion_id, \x27symbol summary\x27 FROM ins_ass WHERE property = \x27summary\x27 RETURNING assertion_id
        ),
        ins_avs AS (
          INSERT INTO assertion_vertex_subject (assertion_id, subject_edge_id)
          SELECT s.from_node, s.id FROM ins_subj s RETURNING assertion_id
        )
        INSERT INTO edge (uid, entity_id, from_node, to_node, discriminator)
        SELECT
          gen_random_uuid(), $10, p.aid, $11::bigint + ((p.sym_id + p.idx) % 80),
          \x27{"locator":{"lineStart":1,"lineEnd":10},"relation":"supports"}\x27
        FROM paired p WHERE p.idx IN (1, 4)
      `, [symEid, assertionEid, subjEid, srcEid, authEid, opEid, sourceNodeId, authorNodeId, opNodeId, evEid, minFileId]);
    });

    await owner.transaction("write", async (tx) => {
      await tx.query("ANALYZE node");
      await tx.query("ANALYZE edge");
      await tx.query("ANALYZE assertion");
      await tx.query("ANALYZE assertion_vertex_subject");
      await tx.query("ANALYZE assertion_edge_subject");
      await tx.query("ANALYZE entity");
    });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
    await owner?.close();
    if (root !== "") rmSync(root, { recursive: true, force: true });
  });

  test("prepareGraphSchema adds edge_entity_to index on existing store without reset", async () => {
    const db = owner!;
    await db.transaction("write", async (tx) => {
      await tx.query("DROP INDEX IF EXISTS edge_entity_to");
      await tx.query("UPDATE madarch_meta.schema_stamp SET stamp = 'pre-edge-entity-to' WHERE name = 'one-graph'");
    });
    const contract = withManifestContract(graphContractOf(manifest));
    const upgraded = await prepareGraphSchema(db, contract, { preserveExisting: true });
    expect(upgraded.reset).toBe(false);
    const { rows } = await db.transaction("snapshot", (tx) =>
      tx.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'edge' AND indexname = 'edge_entity_to'"),
    );
    expect(rows.map((r) => r.indexname)).toEqual(["edge_entity_to"]);
  }, 60_000);

  test("evidence targets and summary CTE execute without Seq Scan on large tables or sys_ids cross joins", async () => {
    const db = owner!;
    const contract = withManifestContract(graphContractOf(manifest));
    const origTx = db.transaction.bind(db);
    let targetsSql = "";
    let targetsParams: unknown[] = [];
    let summarySql = "";
    let summaryParams: unknown[] = [];

    const spyOwner = {
      ...db,
      transaction: async (mode: Parameters<DatabaseOwner["transaction"]>[0], fn: Parameters<DatabaseOwner["transaction"]>[1]) =>
        origTx(mode, async (tx) => {
          const spyTx = {
            ...tx,
            query: async (sql: string, params?: unknown[]) => {
              if (sql.includes("distinct_targets")) {
                targetsSql = sql;
                targetsParams = params ?? [];
              } else if (sql.includes("target_profiles")) {
                summarySql = sql;
                summaryParams = params ?? [];
              }
              return tx.query(sql, params);
            },
          };
          return fn(spyTx as typeof tx);
        }),
    };

    const result = await summarizeEvidenceFindings(spyOwner as DatabaseOwner, contract, { manifest, ruleId: "evidence-applicability" });
    expect(result.unavailable).toBe(1200);
    expect(targetsSql).not.toBe("");
    expect(summarySql).not.toBe("");
    expect(summarySql).not.toContain("CROSS JOIN sys_ids");
    expect(summarySql).not.toContain("jsonb_object_agg");

    await db.transaction("snapshot", async (tx) => {
      const targetExp = await tx.query<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${targetsSql}`, targetsParams);
      const targetNodes = collectPlanNodes(targetExp.rows[0]!["QUERY PLAN"][0]!.Plan);
      const badTargetSeqScans = targetNodes.filter((n) => n["Node Type"] === "Seq Scan" && LARGE_TABLES.has(n["Relation Name"] ?? "") && (n["Actual Loops"] ?? 0) > 0);
      expect(badTargetSeqScans).toEqual([]);
      expect(targetNodes.some((n) => n["Index Name"] === "edge_entity_to" && (n["Actual Loops"] ?? 0) > 0)).toBe(true);

      const summaryExp = await tx.query<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${summarySql}`, summaryParams);
      const summaryNodes = collectPlanNodes(summaryExp.rows[0]!["QUERY PLAN"][0]!.Plan);
      const badSummarySeqScans = summaryNodes.filter((n) => n["Node Type"] === "Seq Scan" && LARGE_TABLES.has(n["Relation Name"] ?? "") && (n["Actual Loops"] ?? 0) > 0);
      expect(badSummarySeqScans).toEqual([]);
      // Ensure active_links does not regress to a Nested Loop Semi Join or jsonb_object_agg
      expect(summaryNodes.some((n) => n["Node Type"] === "Hash Semi Join" || n["Node Type"] === "Merge Semi Join" || n["Node Type"] === "Hash Join")).toBe(true);
      expect(summaryNodes.some((n) => n["Node Type"] === "Merge Right Join")).toBe(false);
    });
  }, 60_000);

  test("concurrent /api/problems summary, warmup, and evidence group page requests coalesce in-flight", async () => {
    // 1. Direct proof via KnowledgeProduct that 5 concurrent summary/warmup callers share 1 SQL execution,
    //    and 4 concurrent evidence-applicability group page callers share 1 paged SQL execution.
    let summarySqlRuns = 0;
    let pageSqlRuns = 0;
    const db = owner!;
    const origTx = db.transaction.bind(db);
    const countedOwner = Object.assign(Object.create(db) as DatabaseOwner, {
      transaction: async (mode: Parameters<DatabaseOwner["transaction"]>[0], fn: Parameters<DatabaseOwner["transaction"]>[1], options?: Parameters<DatabaseOwner["transaction"]>[2]) =>
        origTx(mode, async (tx) => {
          const spyTx = {
            ...tx,
            query: async (sql: string, params?: unknown[]) => {
              if (sql.includes("target_profiles") && sql.includes("COUNT(*) FILTER")) summarySqlRuns += 1;
              if (sql.includes("target_profiles") && sql.includes("filtered AS MATERIALIZED")) pageSqlRuns += 1;
              return tx.query(sql, params);
            },
          };
          return fn(spyTx as typeof tx);
        }, options),
    });
    const product = new KnowledgeProduct({
      productFolder: folder,
      storeRoot: knowledgeRootOf(home),
      readDeadlineMs: 30_000,
    });
    (product as unknown as { open: () => Promise<DatabaseOwner> }).open = async () => countedOwner as DatabaseOwner;
    try {
      const warmupAbort = new AbortController();
      const [warmupResult, ...summaries] = await Promise.all([
        product.prepareProblemCount(warmupAbort.signal),
        product.problemsSummary(),
        product.problemsSummary(),
        product.problemsSummary(),
        product.problemsSummary(),
      ]);
      expect(warmupResult).toBeUndefined();
      expect(summarySqlRuns).toBe(1);
      for (const summary of summaries) {
        expect(summary.open).toBe(1200);
        expect(summary.revision).toBe(summaries[0]!.revision);
      }

      const concurrentPages = await Promise.all([
        product.problemsGroupPage({ rule: "evidence-applicability", offset: 0, limit: 25 }),
        product.problemsGroupPage({ rule: "evidence-applicability", offset: 0, limit: 25 }),
        product.problemsGroupPage({ rule: "evidence-applicability", offset: 0, limit: 25 }),
        product.problemsGroupPage({ rule: "evidence-applicability", offset: 0, limit: 25 }),
      ]);
      expect(pageSqlRuns).toBe(1);
      for (const page of concurrentPages) {
        expect(page.total).toBe(1200);
        expect(page.problems.length).toBe(25);
        expect(page.revision).toBe(summaries[0]!.revision);
      }
    } finally {
      await product.close();
    }

    // 2. End-to-end HTTP verification over a real server: 0 504s with concurrent warmup + open tabs
    await owner!.close();
    owner = undefined;

    const app = join(root, "app");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "index.html"), "<!doctype html><title>app</title>\n");
    server = await startPreparedServer({
      productHome: home,
      knowledgeRoot: knowledgeRootOf(home),
      appFolder: app,
      port: 0,
      readDeadlineMs: 30_000,
      log: () => undefined,
      errorLog: () => undefined,
    });

    const abort = new AbortController();
    const [warmup, ...summaryResponses] = await Promise.all([
      server.prepareProblemCount(folder, abort.signal),
      browserFetch(`${server.url}/products/alx4626/api/problems`),
      browserFetch(`${server.url}/products/alx4626/api/problems?count=1`),
      browserFetch(`${server.url}/products/alx4626/api/problems`),
      browserFetch(`${server.url}/products/alx4626/api/problems?count=1`),
    ]);
    expect(warmup).toBeUndefined();
    const bodies = await Promise.all(summaryResponses.map(async (res) => {
      expect(res.status).toBe(200);
      return await res.json() as { open: number; revision: string };
    }));
    for (const body of bodies) {
      expect(body.open).toBe(1200);
      expect(body.revision).toBe(bodies[0]!.revision);
    }

    const pageResponses = await Promise.all([
      browserFetch(`${server.url}/products/alx4626/api/problems?rule=evidence-applicability&offset=0&limit=25`),
      browserFetch(`${server.url}/products/alx4626/api/problems?rule=evidence-applicability&offset=0&limit=25`),
      browserFetch(`${server.url}/products/alx4626/api/problems?rule=evidence-applicability&offset=0&limit=25`),
      browserFetch(`${server.url}/products/alx4626/api/problems?rule=evidence-applicability&offset=0&limit=25`),
    ]);
    const pages = await Promise.all(pageResponses.map(async (res) => {
      expect(res.status).toBe(200);
      return await res.json() as { total: number; problems: unknown[]; revision: string };
    }));
    for (const page of pages) {
      expect(page.total).toBe(1200);
      expect(page.problems.length).toBe(25);
      expect(page.revision).toBe(bodies[0]!.revision);
    }
  }, 60_000);
});
