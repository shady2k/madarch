import { describe, expect, test } from "bun:test";
import { createDatabaseOwner, type DatabaseOwner } from "../src/adapters/database-owner.js";
import { prepareGraphSchema } from "../src/adapters/schemas/graph.js";
import { generatedTableName, type GraphContract } from "../src/graph/contract.js";
import { sha256Hex } from "../src/graph/digest.js";
import { withManifestContract } from "../src/graph/manifest-contract.js";
import { startupBinding } from "../src/graph/manifest-publication.js";
import { pageEvidenceFindings, summarizeEvidenceFindings } from "../src/graph/records.js";
import { bindWriteCapability, publishGraphDrafts } from "../src/graph/write.js";
import type { KindsManifest, SemanticBinding } from "../src/product/manifest/kinds.js";
import { testStoreServer } from "./test-database.js";

type PlanNode = {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly "Actual Rows"?: number;
  readonly "Actual Loops"?: number;
  readonly Plans?: readonly PlanNode[];
};

function collectPlanNodes(node: PlanNode, out: PlanNode[] = []): PlanNode[] {
  out.push(node);
  for (const child of node.Plans ?? []) collectPlanNodes(child, out);
  return out;
}

describe("ALX-4626: selective candidate read volume and unavailable path-dispatch classification", () => {
  test("selective >50 candidate targets do not scan non-candidate evidence edges", async () => {
    const contract: GraphContract = withManifestContract({
      vertex: [
        {
          name: "identity-target",
          table: generatedTableName("identity-target", "vertex"),
          key: ["slug"],
          fields: [{ name: "slug", type: "text" }],
          capability: "fixture",
          evidence: { immutable: true },
        },
        {
          name: "retained",
          table: generatedTableName("retained", "vertex"),
          key: ["digest"],
          fields: [{ name: "digest", type: "text" }, { name: "body", type: "text" }],
          capability: "fixture",
          evidence: { immutable: true, digestField: "digest", contentField: "body", digestAlgorithm: "sha256" },
        },
        {
          name: "note",
          table: generatedTableName("note", "vertex"),
          key: ["slug"],
          fields: [{ name: "slug", type: "text" }, { name: "body", type: "text" }],
          capability: "fixture",
        },
      ],
      edge: [],
      dictionary: [],
    });
    const selectiveOwner = await createDatabaseOwner({ cluster: await testStoreServer(), database: `alx4626_sel_${Date.now()}` });
    try {
      await selectiveOwner.ready;
      await prepareGraphSchema(selectiveOwner, contract);
      const { binding } = await selectiveOwner.transaction("write", (tx) =>
        startupBinding(tx, contract, "selective-fixture", [
          { kind: "identity-target", properties: ["*"], assert: true, retractOwn: true },
          { kind: "retained", properties: ["*"], assert: true, retractOwn: true },
          { kind: "note", properties: ["*"], assert: true, retractOwn: true },
        ]),
      );

      // 55 sparse candidate targets (retained without stored bytes -> target_unavailable = true, 2 evidence edges each = 110 edges)
      // + 20 active non-candidate targets (identity-target -> target_unavailable = false, target_digest = null, 30 evidence edges each = 600 edges)
      // Total evidence edges = 710; candidate targets = 55 (>50); candidate evidence edges = 110.
      await selectiveOwner.transaction("write", async (tx) => {
        bindWriteCapability(tx, binding);
        const sparseDigests = Array.from({ length: 55 }, (_, i) => sha256Hex(Buffer.from(`missing-${i}`)));
        const targetDrafts = [
          ...sparseDigests.map((digest) => ({
            kind: "retained",
            key: { digest },
            values: {},
            producer: "fixture",
            producerVersion: "1",
          })),
          ...Array.from({ length: 20 }, (_, i) => ({
            kind: "identity-target",
            key: { slug: `ok-${i}` },
            values: {},
            producer: "fixture",
            producerVersion: "1",
          })),
        ];
        await publishGraphDrafts(tx, contract, { vertices: targetDrafts, edges: [], removals: [] });
        const noteDrafts: Array<Parameters<typeof publishGraphDrafts>[2]["vertices"][number]> = [];
        for (let i = 0; i < 55; i++) {
          noteDrafts.push({
            kind: "note",
            key: { slug: `sparse-${i}` },
            values: { body: `sparse-${i}` },
            producer: "fixture",
            producerVersion: "1",
            evidence: [{ target: { kind: "retained", key: { digest: sparseDigests[i]! } } }],
          });
        }
        for (let t = 0; t < 20; t++) {
          for (let j = 0; j < 15; j++) {
            noteDrafts.push({
              kind: "note",
              key: { slug: `dense-${t}-${j}` },
              values: { body: `dense-${t}-${j}` },
              producer: "fixture",
              producerVersion: "1",
              evidence: [{ target: { kind: "identity-target", key: { slug: `ok-${t}` } } }],
            });
          }
        }
        await publishGraphDrafts(tx, contract, { vertices: noteDrafts, edges: [], removals: [] });
        await tx.query("ANALYZE node");
        await tx.query("ANALYZE edge");
        await tx.query("ANALYZE assertion");
        await tx.query("ANALYZE assertion_vertex_subject");
      });

      const origTx = selectiveOwner.transaction.bind(selectiveOwner);
      let summarySql = "";
      let summaryParams: unknown[] = [];
      const spyOwner = {
        ...selectiveOwner,
        transaction: async (mode: Parameters<DatabaseOwner["transaction"]>[0], fn: Parameters<DatabaseOwner["transaction"]>[1]) =>
          origTx(mode, async (tx) => {
            const spyTx = {
              ...tx,
              query: async (sql: string, params?: unknown[]) => {
                if (sql.includes("target_profiles")) {
                  summarySql = sql;
                  summaryParams = params ?? [];
                }
                return tx.query(sql, params);
              },
            };
            return fn(spyTx as typeof tx);
          }),
      };

      const summary = await summarizeEvidenceFindings(spyOwner as DatabaseOwner, contract, { ruleId: "evidence-applicability" });
      expect(summary.unavailable).toBe(110);
      expect(summary.stale).toBe(0);
      expect(summarySql).not.toBe("");

      await selectiveOwner.transaction("snapshot", async (tx) => {
        const exp = await tx.query<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${summarySql}`, summaryParams);
        const nodes = collectPlanNodes(exp.rows[0]!["QUERY PLAN"][0]!.Plan);
        // Candidate evidence edges (~110) + candidate subject lookups (~385) stay well below 700,
        // whereas an unfiltered scan (or forced OFFSET 0 at >50 candidates) reads all >= 710 evidence edges (+ subject lookups >= 1,095).
        const evEntityRows = nodes
          .filter((n) => n["Index Name"] === "edge_entity_to" && (n["Actual Loops"] ?? 0) > 0)
          .reduce((acc, n) => acc + (n["Actual Rows"] ?? 0) * (n["Actual Loops"] ?? 1), 0);
        expect(evEntityRows).toBeGreaterThanOrEqual(110);
        expect(evEntityRows).toBeLessThan(700);
      });
    } finally {
      await selectiveOwner.close();
    }
  }, 60_000);

  test("unavailable target with missing bytes still classifies revoked locator.path as stale via path dispatch", async () => {
    const contract: GraphContract = withManifestContract({
      vertex: [
        {
          name: "retained",
          table: generatedTableName("retained", "vertex"),
          key: ["digest"],
          fields: [{ name: "digest", type: "text" }, { name: "body", type: "text" }],
          capability: "fixture",
          evidence: { immutable: true, digestField: "digest", contentField: "body", digestAlgorithm: "sha256" },
        },
        {
          name: "fixture-source",
          table: generatedTableName("fixture-source", "vertex"),
          key: ["path"],
          fields: [{ name: "path", type: "text" }],
          capability: "fixture",
        },
        {
          name: "note",
          table: generatedTableName("note", "vertex"),
          key: ["slug"],
          fields: [{ name: "slug", type: "text" }, { name: "body", type: "text" }],
          capability: "fixture",
        },
      ],
      edge: [
        {
          name: "supports",
          from: ["retained"],
          to: ["fixture-source"],
          fields: [],
          repeats: false,
          capability: "fixture",
          cardinality: { from: "many", to: "many" },
          labels: { en: { out: "supports", in: "supported by" }, ru: { out: "supports", in: "supported by" } },
        },
      ],
      dictionary: [],
    });
    const fakeManifest = {
      semanticBindings: new Map<string, SemanticBinding>([
        ["evidence-support", { kind: "retained", fields: {}, edges: { about: { kind: "supports", direction: "from" as const, line: 1 } }, line: 1 }],
        ["file", { kind: "fixture-source", fields: {}, line: 1 }],
      ]),
    } as Pick<KindsManifest, "semanticBindings">;

    const pathOwner = await createDatabaseOwner({ cluster: await testStoreServer(), database: `alx4626_path_${Date.now()}` });
    try {
      await pathOwner.ready;
      await prepareGraphSchema(pathOwner, contract);
      const { binding } = await pathOwner.transaction("write", (tx) =>
        startupBinding(tx, contract, "path-dispatch-fixture", [
          { kind: "retained", properties: ["*"], assert: true, retractOwn: true },
          { kind: "fixture-source", properties: ["*"], assert: true, retractOwn: true },
          { kind: "supports", properties: ["*"], assert: true, retractOwn: true },
          { kind: "note", properties: ["*"], assert: true, retractOwn: true },
        ]),
      );

      const digest = sha256Hex(Buffer.from("missing bytes payload"));
      await pathOwner.transaction("write", async (tx) => {
        bindWriteCapability(tx, binding);
        // Publish retained target WITHOUT body (no stored bytes -> target_unavailable = true)
        // and two sources: active.ts (stays active) and revoked.ts (will be revoked).
        await publishGraphDrafts(tx, contract, {
          vertices: [
            { kind: "retained", key: { digest }, values: {}, producer: "fixture", producerVersion: "1" },
            { kind: "fixture-source", key: { path: "active.ts" }, values: {}, producer: "fixture", producerVersion: "1" },
            { kind: "fixture-source", key: { path: "revoked.ts" }, values: {}, producer: "fixture", producerVersion: "1" },
          ],
          edges: [
            { kind: "supports", from: { kind: "retained", key: { digest } }, to: { kind: "fixture-source", key: { path: "active.ts" } }, producer: "fixture", producerVersion: "1" },
            { kind: "supports", from: { kind: "retained", key: { digest } }, to: { kind: "fixture-source", key: { path: "revoked.ts" } }, producer: "fixture", producerVersion: "1" },
          ],
          removals: [],
        });
        // Revoke revoked.ts support -> mixed sources => has_path_dispatch = true, base_support = 'unknown'
        await publishGraphDrafts(tx, contract, {
          vertices: [],
          edges: [],
          removals: [],
          edgeRemovals: [
            { kind: "supports", from: { kind: "retained", key: { digest } }, to: { kind: "fixture-source", key: { path: "revoked.ts" } }, producer: "fixture" },
          ],
        });
        // Publish note assertion with evidence pointing to retained target, NO support_edge_id, locator.path = revoked.ts
        await publishGraphDrafts(tx, contract, {
          vertices: [
            {
              kind: "note",
              key: { slug: "n1" },
              values: { body: "claim" },
              producer: "fixture",
              producerVersion: "1",
              evidence: [{
                target: { kind: "retained", key: { digest } },
                locator: { path: "revoked.ts" },
              }],
            },
          ],
          edges: [],
          removals: [],
        });
      });

      const summary = await summarizeEvidenceFindings(pathOwner, contract, { manifest: fakeManifest, ruleId: "evidence-applicability" });
      expect(summary.stale).toBe(1);
      expect(summary.unavailable).toBe(0);

      const page = await pageEvidenceFindings(pathOwner, contract, { manifest: fakeManifest, ruleId: "evidence-applicability", offset: 0, limit: 10 });
      expect(page.total).toBe(1);
      expect(page.items[0]!.kind).toBe("stale");
    } finally {
      await pathOwner.close();
    }
  }, 60_000);
});
