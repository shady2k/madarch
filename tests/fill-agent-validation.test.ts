import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { type Operations } from "../packages/contracts/operations/src/index.ts";
import { type MockRunFn } from "./fill-agent-fixture.ts";
import type { AiRunObserver, AiUsageSample } from "../packages/contracts/ai/src/index.ts";
import { withMdFixture } from "./fill-agent-harness.ts";

type Inv = { kinds: { kind: string; schema: { prefix?: string } }[] };
type Report = { value: { status: string; producers: { nodes: number }[]; problems: { message: string }[] } };

async function withCwd<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(prev);
  }
}

const parseInv = (ctx: Readonly<Record<string, unknown>>) =>
  (JSON.parse(String(ctx.initialMessage)) as { inventory: Inv }).inventory;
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
const kindOf = (inv: Inv, prefix: string) => {
  const found = inv.kinds.find(({ schema }) => schema.prefix === prefix);
  assert.ok(found, prefix);
  return found.kind;
};
const reqProp = (kind: string, ref: string, id: string, lineEnd = 1) => ({
  fact: { intent: "entity" as const, entityKind: kind, ref, fields: { identifier: ref, statement: "Valid" } },
  citation: { id, lineStart: 1, lineEnd },
});
const firstId = (obs: unknown) => (obs as { items?: { id: string }[] } | undefined)?.items?.[0]?.id ?? "";

function relPathRunner(): MockRunFn {
  return async ({ open, observer, signal }) => {
    const inv = parseInv(open.context);
    const out = (await open.mcpGrant?.call("graph.search", { type: "document", query: "README" }, signal))?.output;
    await emit(
      observer,
      open.runId,
      1,
      JSON.stringify({ status: "complete", proposals: [reqProp(kindOf(inv, "requirement"), "R-1", firstId(out))] }),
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
        if (standalone) await ops.invoke("fill.run", { source: src, producers: ["repo", "markdown"] });
        const rep = (await ops.invoke("fill.run", {
          source: src,
          producers: standalone ? ["agent"] : ["repo", "markdown", "agent"],
        })) as Report;
        assert.equal(rep.value.status, "completed", JSON.stringify(rep.value.problems));
        assert.equal(rep.value.producers.at(-1)?.nodes, 1);
      });
    }));
}

function invalidTurnRunner(badText: string): MockRunFn {
  return async ({ open, observer, signal }) => {
    const inv = parseInv(open.context);
    const out = (await open.mcpGrant?.call("graph.search", { type: "document", query: "README" }, signal))?.output;
    await emit(
      observer,
      open.runId,
      1,
      JSON.stringify({ status: "continue", proposals: [reqProp(kindOf(inv, "requirement"), "R-KEEP", firstId(out))] }),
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
      const rep = (await ops.invoke("fill.run", {
        source: { kind: "git-repo", path: dir },
        producers: ["repo", "markdown", "agent"],
        budget: { maxTurns: 4 },
      })) as Report;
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
    const inv = parseInv(open.context);
    const out = (await open.mcpGrant?.call("graph.search", { type: "document", query: "README" }, signal))?.output;
    await emit(
      observer,
      open.runId,
      1,
      JSON.stringify({ status: "continue", proposals: mixedProposals(kindOf(inv, "requirement"), firstId(out)) }),
    );
    await open.mcpGrant?.call("graph.search", { limit: 101 }, signal);
    throw new Error("Invalid tool input must end the agent session");
  };
}

void test("an invalid graph tool input ends the agent session without writing buffered proposals", async () => {
  await withMdFixture(malformedRunner(), async (ops, dir) => {
    const rep = (await ops.invoke("fill.run", {
      source: { kind: "git-repo", path: dir },
      producers: ["repo", "markdown", "agent"],
      budget: { maxTurns: 5 },
    })) as Report;
    assert.deepEqual([rep.value.status, rep.value.producers.at(-1)?.nodes], ["partial", 0]);
    assert.ok(rep.value.problems.some((p) => p.message === "AI request failed (provider_error)"));
  });
});

type IdOut = { value: { entity: { id: string } } };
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
  await ops.invoke("fill.run", { source: { kind: "git-repo", path: dir }, producers: ["repo", "markdown"] });
  const svc = (await ops.invoke("service.upsert", { requestId: "svc", name: "App" })) as IdOut;
  const base = { fillMode: "agent", evidence: ev };
  const cmp = (await ops.invoke("component.upsert", {
    requestId: "fc",
    ownerId: svc.value.entity.id,
    name: "s",
    title: "S",
    componentKind: "plugin",
    description: "Agent text",
    ...base,
  })) as IdOut;
  const doc = (await ops.invoke("document.upsert", {
    requestId: "fd",
    identifier: "fd",
    kind: "note",
    title: "F",
    content: "A",
    path: "README.md",
    sourceRef: `${sha}:README.md:5-5`,
    ...base,
  })) as IdOut;
  return [cmp.value.entity.id, doc.value.entity.id];
}

void test("agent refuses to cite synthetic nodes from previous agent runs", async () => {
  let fakeIds: string[] = [];
  const runFn: MockRunFn = async ({ open, observer }) => {
    const inv = parseInv(open.context);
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
    const rep = (await ops.invoke("fill.run", {
      source: { kind: "git-repo", path: dir },
      producers: ["agent"],
      budget: { maxTurns: 2 },
    })) as Report;
    assert.deepEqual([rep.value.status, rep.value.producers.at(-1)?.nodes], ["partial", 0]);
  });
});
