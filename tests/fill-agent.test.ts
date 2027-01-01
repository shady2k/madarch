import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";
import { entityDetailReply, entityPageReply } from "../test-support/entity-test-operations.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { makeKWithHost, makeMdFixture, type MockRunFn } from "./fill-agent-fixture.ts";
import type { AiRunObserver, AiUsageSample } from "../packages/contracts/ai/src/index.ts";
import { firstSearchId, parseInventory, withMdFixture, wrapScopedOps } from "./fill-agent-harness.ts";
const glossaryResolve = defineOperation<GraphRow, z.infer<typeof entityDetailReply>>("glossary-term.resolve", (raw) =>
  entityDetailReply.parse(raw),
);
const requirementResolve = defineOperation<GraphRow, z.infer<typeof entityDetailReply>>("requirement.resolve", (raw) =>
  entityDetailReply.parse(raw),
);
const adrList = defineOperation<GraphRow, z.infer<typeof entityPageReply>>("adr.list", (raw) =>
  entityPageReply.parse(raw),
);
const documentList = defineOperation<GraphRow, z.infer<typeof entityPageReply>>("document.list", (raw) =>
  entityPageReply.parse(raw),
);
const adrGet = defineOperation<GraphRow, z.infer<typeof entityDetailReply>>("adr.get", (raw) =>
  entityDetailReply.parse(raw),
);
const adrUpdate = defineOperation<GraphRow, GraphRow>("adr.update", (raw) => graphRow.parse(raw));
const adrLink = defineOperation<GraphRow, GraphRow>("adr.relation.link", (raw) => graphRow.parse(raw));

const emitMsg = (obs: AiRunObserver, runId: string, seq: number, text: string) =>
  obs.onEvent({ runId, sequence: seq, kind: "message", timestamp: new Date().toISOString(), text });
const emitUsage = (obs: AiRunObserver, runId: string, seq: number, totalTokens: number): Promise<AiUsageSample> => {
  const sample: AiUsageSample = { scope: "run", sequence: seq, source: "mock", mode: "delta", totalTokens };
  return Promise.resolve(
    obs.onEvent({ runId, sequence: seq, kind: "usage", timestamp: new Date().toISOString(), usage: sample }),
  ).then(() => sample);
};
const codeLink = (
  known: (p: string) => string,
  citation: { id: string; lineStart: number; lineEnd: number },
  repo: string,
) => ({
  citation,
  fact: {
    intent: "relation" as const,
    relationType: "depends_on",
    fromRef: "cmp",
    fromKind: known("component"),
    toRef: "file",
    toKind: known("file"),
    toWhere: { path: "src/store.ts" },
    toOwner: { ref: "repo", kind: known("repository"), where: { name: repo } },
  },
});
function proposals(known: (prefix: string) => string, id: string, repo: string) {
  const citation = { id, lineStart: 1, lineEnd: 1 };
  const entity = (kind: string, ref: string, fields: GraphRow) => ({
    fact: { intent: "entity" as const, entityKind: known(kind), ref, fields },
    citation,
  });
  return [
    entity("glossary-term", "existing", {
      identifier: "graph",
      name: "Graph",
      definition: "Replacement",
      status: "active",
    }),
    entity("glossary-term", "new-term", {
      identifier: "store",
      name: "Store",
      definition: "Stores nodes",
      status: "active",
    }),
    entity("use-case", "uc", { identifier: "UC-1", name: "Find nodes", goal: "Search graph nodes" }),
    entity("requirement", "req", { identifier: "R-1", statement: "Readers can search nodes" }),
    entity("service", "svc", { name: "App" }),
    {
      citation,
      fact: {
        intent: "entity" as const,
        entityKind: known("component"),
        ref: "cmp",
        ownerRef: "svc",
        fields: { title: "Store", name: "store", componentKind: "plugin" },
      },
    },
    codeLink(known, citation, repo),
  ];
}
function mockRunner(repo: string): MockRunFn {
  return async ({ open, observer, signal }) => {
    const inv = parseInventory(open.context);
    assert.ok(inv.kinds.find(({ schema }) => schema.prefix === "document")?.observedCount);
    const out = await open.mcpGrant?.call(graphOperation.search.name, { type: "document", query: "README" }, signal);
    const id = firstSearchId(out?.output);
    assert.ok(id);
    const known = (p: string) => {
      const f = inv.kinds.find(({ schema }) => schema.prefix === p);
      assert.ok(f, p);
      return f.kind;
    };
    const s1 = await emitUsage(observer, open.runId, 1, 5);
    await emitMsg(
      observer,
      open.runId,
      2,
      JSON.stringify({ status: "complete", proposals: proposals(known, id, repo) }),
    );
    const s2 = await emitUsage(observer, open.runId, 3, 5);
    return {
      runId: open.runId,
      outcome: "completed",
      usage: { status: "complete", totalTokens: 10, samples: [s1, s2] },
      finalSequence: 3,
    };
  };
}
void test("agent reads deterministic sources and fills semantic gaps through owner operations", async () => {
  const fx = makeMdFixture();
  const { kernel: k, host } = makeKWithHost(mockRunner(path.basename(fx.dir)));
  await k.start();
  try {
    await k.use(operations, async (base) => {
      const ops = wrapScopedOps(k, host, base);
      const report = await fillRun.call(ops, {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["repo", "markdown", "db-schema", "agent"],
        budget: { maxTurns: 4, maxTokens: 20 },
      });
      assert.equal(report.value.status, "completed", JSON.stringify(report.value.problems));
      const agent = report.value.producers.at(-1);
      assert.deepEqual([agent?.producerId, agent?.nodes, agent?.edges], ["agent", 5, 1]);
      const term = await glossaryResolve.call(ops, { identifier: "graph" });
      assert.deepEqual([term.entity.definition, term.entity.fillMode], ["Nodes.", "deterministic"]);
      const req = await requirementResolve.call(ops, { identifier: "R-1" });
      const evidence = graphRow.parse(req.entity.evidence);
      assert.deepEqual([evidence.path, evidence.lineStart], ["README.md", 5]);
      assert.ok(typeof evidence.digest === "string");
      assert.match(evidence.digest, /^[a-f0-9]{64}$/);
    });
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
void test("agent exhausts its soft token budget with overshoot and partial result", async () => {
  const runFn: MockRunFn = async ({ open, observer }) => {
    const s = await emitUsage(observer, open.runId, 1, 3);
    return {
      runId: open.runId,
      outcome: "cancelled",
      reason: "token_budget_exceeded",
      usage: { status: "complete", totalTokens: 3, samples: [s] },
      finalSequence: 1,
    };
  };
  await withMdFixture(runFn, async (ops, dir) => {
    const rep = await fillRun.call(ops, {
      source: { kind: "git-repo", path: dir },
      producers: ["agent"],
      budget: { maxTokens: 2 },
    });
    assert.equal(rep.value.status, "partial");
    assert.match(rep.value.problems[0]?.message ?? "", /token budget/i);
  });
});
void test("agent times out a stalled provider and signals it to stop", async () => {
  let signal: AbortSignal | undefined;
  const runFn: MockRunFn = ({ signal: s }) => {
    signal = s;
    return new Promise((_, reject) => {
      s.addEventListener("abort", () => {
        reject(new Error("aborted"));
      });
    });
  };
  await withMdFixture(runFn, async (ops, dir) => {
    const rep = await fillRun.call(ops, {
      source: { kind: "directory", path: dir },
      producers: ["agent"],
      budget: { timeoutMs: 250 },
    });
    assert.ok(signal?.aborted);
    assert.equal(rep.value.status, "cancelled");
  });
});
async function assertAdrPreserved(ops: Operations, dir: string) {
  const rep = await fillRun.call(ops, {
    source: { kind: "git-repo", path: dir },
    producers: ["repo", "markdown", "db-schema", "agent"],
  });
  assert.equal(rep.value.producers.at(-1)?.nodes, 0);
  const listed = (await adrList.call(ops, {})).items[0];
  assert.ok(listed);
  const adr = (await adrGet.call(ops, { id: listed.id })).entity;
  assert.ok(adr);
  assert.deepEqual([adr.status, adr.context, adr.decision, adr.fillMode], ["accepted", "C.", "D.", "deterministic"]);
  const docId = (await documentList.call(ops, {})).items[0]?.id ?? "";
  const link = { requestId: "dl", relationType: "decides", fromId: adr.id, toId: docId, note: "det" };
  await adrLink.call(ops, { ...link, fillMode: "deterministic" });
  const upd = await adrUpdate.call(ops, {
    requestId: "au",
    id: adr.id,
    patch: { decision: "X", fillMode: "agent" },
  });
  assert.equal(graphRow.parse(upd.value).unchanged, true);
  const rel = await adrLink.call(ops, { ...link, requestId: "al", note: "ag", fillMode: "agent" });
  const value = graphRow.parse(rel.value);
  const relation = graphRow.parse(value.relation);
  assert.deepEqual([value.unchanged, relation.note, relation.fillMode], [true, "det", "deterministic"]);
}
function adrRunner(): MockRunFn {
  return async ({ open, observer, signal }) => {
    const inv = parseInventory(open.context);
    const doc = await open.mcpGrant?.call(graphOperation.search.name, { type: "document", query: "ADR" }, signal);
    const adr = inv.kinds.find(({ schema }) => schema.prefix === "adr");
    const fact = {
      intent: "entity" as const,
      entityKind: adr?.kind ?? "",
      ref: "adr",
      fields: { identifier: "ADR-0001", title: "ADR", status: "rejected", context: "N", decision: "N" },
    };
    const text = JSON.stringify({
      status: "complete",
      proposals: [{ fact, citation: { id: firstSearchId(doc?.output), lineStart: 1, lineEnd: 1 } }],
    });
    await emitMsg(observer, open.runId, 1, text);
    const s1 = await emitUsage(observer, open.runId, 2, 2);
    return {
      runId: open.runId,
      outcome: "completed",
      usage: { status: "complete", totalTokens: 2, samples: [s1] },
      finalSequence: 2,
    };
  };
}
void test("agent preserves deterministic ADR fields and relations", () =>
  withMdFixture(adrRunner(), assertAdrPreserved));
