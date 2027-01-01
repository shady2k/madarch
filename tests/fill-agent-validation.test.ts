import { z } from "zod";
import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";
import { entityWriteReply } from "../test-support/entity-test-operations.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { type Operations } from "../packages/contracts/operations/src/index.ts";
import { type MockRunFn } from "./fill-agent-fixture.ts";
import type { AiRunObserver, AiUsageSample } from "../packages/contracts/ai/src/index.ts";
import { firstSearchId, parseInventory, withMdFixture } from "./fill-agent-harness.ts";

const serviceUpsert = defineOperation<GraphRow, z.infer<typeof entityWriteReply>>("service.upsert", (raw) =>
  entityWriteReply.parse(raw),
);
const componentUpsert = defineOperation<GraphRow, z.infer<typeof entityWriteReply>>("component.upsert", (raw) =>
  entityWriteReply.parse(raw),
);
const documentUpsert = defineOperation<GraphRow, z.infer<typeof entityWriteReply>>("document.upsert", (raw) =>
  entityWriteReply.parse(raw),
);

async function withCwd<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(prev);
  }
}

const emit = (o: AiRunObserver, id: string, seq: number, text: string) =>
  o.onEvent({ runId: id, sequence: seq, kind: "message", timestamp: new Date().toISOString(), text });
const use = async (o: AiRunObserver, id: string, seq: number, n: number) => {
  const s: AiUsageSample = { scope: "run", sequence: seq, source: "mock", mode: "delta", totalTokens: n };
  await o.onEvent({ runId: id, sequence: seq, kind: "usage", timestamp: new Date().toISOString(), usage: s });
  return s;
};
const okRun = (id: string, samples: AiUsageSample[], seq: number) => ({
  runId: id,
  outcome: "completed" as const,
  usage: { status: "complete" as const, totalTokens: samples.reduce((a, b) => a + b.totalTokens, 0), samples },
  finalSequence: seq,
});
const kindOf = (inv: ReturnType<typeof parseInventory>, prefix: string) => {
  const found = inv.kinds.find(({ schema }) => schema.prefix === prefix);
  assert.ok(found, prefix);
  return found.kind;
};
const reqProp = (kind: string, ref: string, id: string, lineEnd = 1) => ({
  fact: { intent: "entity" as const, entityKind: kind, ref, fields: { identifier: ref, statement: "Valid" } },
  citation: { id, lineStart: 1, lineEnd },
});

function relPathRunner(): MockRunFn {
  return async ({ open, observer, signal }) => {
    const inv = parseInventory(open.context);
    const out = (await open.mcpGrant?.call(graphOperation.search.name, { type: "document", query: "README" }, signal))
      ?.output;
    await emit(
      observer,
      open.runId,
      1,
      JSON.stringify({
        status: "complete",
        proposals: [reqProp(kindOf(inv, "requirement"), "R-1", firstSearchId(out))],
      }),
    );
    return okRun(open.runId, [await use(observer, open.runId, 2, 2)], 2);
  };
}

for (const [label, rel, standalone] of [
  [". combined", ".", false],
  [". standalone", ".", true],
  [".. standalone", "..", true],
] as const) {
  void test(`agent resolves relative source.path (${label})`, () =>
    withMdFixture(relPathRunner(), async (ops, dir) => {
      const runDir = rel === ".." ? path.join(dir, "sub") : dir;
      if (rel === "..") fs.mkdirSync(runDir);
      await withCwd(runDir, async () => {
        const src = { kind: "git-repo", path: rel };
        if (standalone) await fillRun.call(ops, { source: src, producers: ["repo", "markdown"] });
        const rep = await fillRun.call(ops, {
          source: src,
          producers: standalone ? ["agent"] : ["repo", "markdown", "agent"],
        });
        assert.equal(rep.value.status, "completed", JSON.stringify(rep.value.problems));
        assert.equal(rep.value.producers.at(-1)?.nodes, 1);
      });
    }));
}

function invalidTurnRunner(badText: string): MockRunFn {
  return async ({ open, observer, signal }) => {
    const inv = parseInventory(open.context);
    const out = (await open.mcpGrant?.call(graphOperation.search.name, { type: "document", query: "README" }, signal))
      ?.output;
    await emit(
      observer,
      open.runId,
      1,
      JSON.stringify({
        status: "continue",
        proposals: [reqProp(kindOf(inv, "requirement"), "R-KEEP", firstSearchId(out))],
      }),
    );
    await emit(observer, open.runId, 2, badText);
    return okRun(open.runId, [await use(observer, open.runId, 3, 4)], 3);
  };
}

for (const [label, badText] of [
  ["not-json", "not-json"],
  ["empty-object", "{}"],
  ["invalid-status", '{"proposals":[],"status":"done"}'],
  ["missing-status", '{"proposals":[]}'],
  ["forbids-tokens-field", '{"tokens":5,"proposals":[],"status":"complete"}'],
] as const) {
  void test(`agent rejects invalid buffered response (${label}) without writing partial proposals`, () =>
    withMdFixture(invalidTurnRunner(badText), async (ops, dir) => {
      const rep = await fillRun.call(ops, {
        source: { kind: "git-repo", path: dir },
        producers: ["repo", "markdown", "agent"],
        budget: { maxTurns: 4 },
      });
      assert.deepEqual([rep.value.status, rep.value.producers.at(-1)?.nodes], ["partial", 0]);
      assert.ok(rep.value.problems.some((p) => p.message.startsWith("Invalid agent response:")));
    }));
}

function mixedProposals(rk: string, id: string) {
  const cit = { id, lineStart: 1, lineEnd: 1 };
  return [
    reqProp(rk, "R-GOOD", id),
    {},
    { fact: { intent: "entity", entityKind: rk, ref: "no-fields" }, citation: cit },
    { fact: { intent: "bogus", fromKind: rk, toKind: rk }, citation: cit },
    { fact: { intent: "relation", fromKind: rk, toKind: rk }, citation: cit },
    reqProp(rk, "R-SPAN", id, 101),
  ];
}

function malformedRunner(): MockRunFn {
  return async ({ open, observer, signal }) => {
    const inv = parseInventory(open.context);
    const out = (await open.mcpGrant?.call(graphOperation.search.name, { type: "document", query: "README" }, signal))
      ?.output;
    await emit(
      observer,
      open.runId,
      1,
      JSON.stringify({ status: "continue", proposals: mixedProposals(kindOf(inv, "requirement"), firstSearchId(out)) }),
    );
    await open.mcpGrant?.call(graphOperation.search.name, { limit: 101 }, signal);
    throw new Error("Invalid tool input must end the agent session");
  };
}

void test("an invalid graph tool input ends the agent session without writing buffered proposals", async () => {
  await withMdFixture(malformedRunner(), async (ops, dir) => {
    const rep = await fillRun.call(ops, {
      source: { kind: "git-repo", path: dir },
      producers: ["repo", "markdown", "agent"],
      budget: { maxTurns: 5 },
    });
    assert.deepEqual([rep.value.status, rep.value.producers.at(-1)?.nodes], ["partial", 0]);
    assert.ok(rep.value.problems.some((p) => p.message === "AI request failed (provider_error)"));
  });
});

async function seedSyntheticNodes(ops: Operations, dir: string): Promise<string[]> {
  const sha = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const ev = {
    source: path.basename(dir),
    path: "README.md",
    lineStart: 5,
    lineEnd: 5,
    commitSha: sha,
    digest: "0".repeat(64),
    verifiedAt: "2026-12-20T00:00:00.000Z",
  };
  await fillRun.call(ops, { source: { kind: "git-repo", path: dir }, producers: ["repo", "markdown"] });
  const svc = await serviceUpsert.call(ops, { requestId: "svc", name: "App" });
  const base = { fillMode: "agent", evidence: ev };
  const cmp = await componentUpsert.call(ops, {
    requestId: "fc",
    ownerId: svc.value.entity.id,
    name: "s",
    title: "S",
    componentKind: "plugin",
    description: "Agent text",
    ...base,
  });
  const doc = await documentUpsert.call(ops, {
    requestId: "fd",
    identifier: "fd",
    kind: "note",
    title: "F",
    content: "A",
    path: "README.md",
    sourceRef: `${sha}:README.md:5-5`,
    ...base,
  });
  return [cmp.value.entity.id, doc.value.entity.id];
}

void test("agent refuses to cite synthetic nodes from previous agent runs", async () => {
  let fakeIds: string[] = [];
  const runFn: MockRunFn = async ({ open, observer }) => {
    const inv = parseInventory(open.context);
    await emit(
      observer,
      open.runId,
      1,
      JSON.stringify({
        status: "complete",
        proposals: fakeIds.map((id, i) => reqProp(kindOf(inv, "requirement"), `R-FAKE-${String(i)}`, id)),
      }),
    );
    return okRun(open.runId, [await use(observer, open.runId, 2, 1)], 2);
  };
  await withMdFixture(runFn, async (ops, dir) => {
    fakeIds = await seedSyntheticNodes(ops, dir);
    const rep = await fillRun.call(ops, {
      source: { kind: "git-repo", path: dir },
      producers: ["agent"],
      budget: { maxTurns: 2 },
    });
    assert.deepEqual([rep.value.status, rep.value.producers.at(-1)?.nodes], ["failed", 0]);
  });
});
