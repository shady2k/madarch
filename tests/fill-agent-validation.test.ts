import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { executableAgentRunner } from "../apps/madarch/src/fill-agent-runner.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import type { AgentRunner } from "../plugins/fill/agent/src/index.ts";
import { makeK, makeMdFixture } from "./fill-agent-fixture.ts";

type Turn = Awaited<ReturnType<AgentRunner>>;
type Report = { value: { status: string; producers: { nodes: number }[]; problems: { message: string }[] } };
type Ctx = Parameters<AgentRunner>[0];

async function withCwd<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(prev);
  }
}

const kindOf = (inv: Ctx["inventory"], prefix: string) => {
  const found = inv.kinds.find(({ schema }) => schema.prefix === prefix);
  assert.ok(found, prefix);
  return found.kind;
};
const reqProp = (kind: string, ref: string, id: string, lineEnd = 1) => ({
  fact: { intent: "entity" as const, entityKind: kind, ref, fields: { identifier: ref, statement: "Valid" } },
  citation: { id, lineStart: 1, lineEnd },
});
const readDoc: Turn = { tokens: 1, read: { name: "graph.search", input: { type: "document", query: "README" } } };
const firstId = (obs: unknown) => (obs as { items?: { id: string }[] } | undefined)?.items?.[0]?.id ?? "";

for (const [label, rel, standalone] of [
  [". combined", ".", false],
  [". standalone", ".", true],
  [".. standalone", "..", true],
] as const) {
  void test(`agent resolves relative source.path (${label})`, async () => {
    const fx = makeMdFixture();
    const runDir = rel === ".." ? path.join(fx.dir, "sub") : fx.dir;
    if (rel === "..") fs.mkdirSync(runDir);
    let step = 0;
    const k = makeK(({ inventory, observation }) =>
      ++step === 1
        ? Promise.resolve(readDoc)
        : Promise.resolve({
            tokens: 1,
            status: "complete",
            proposals: [reqProp(kindOf(inventory, "requirement"), `R-${String(step)}`, firstId(observation))],
          }),
    );
    await k.start();
    try {
      await withCwd(runDir, () =>
        k.use(operations, async (ops) => {
          const src = { kind: "git-repo", path: rel };
          if (standalone) await ops.invoke("fill.run", { source: src, producers: ["repo", "markdown"] });
          const req = { source: src, ...(standalone ? { producers: ["agent"] } : {}) };
          const rep = (await ops.invoke("fill.run", req)) as Report;
          assert.equal(rep.value.status, "completed", JSON.stringify(rep.value.problems));
          assert.equal(rep.value.producers.at(-1)?.nodes, 1);
        }),
      );
    } finally {
      await k.stop();
      fx.cleanup();
    }
  });
}

for (const [label, badTurn] of [
  ["empty", { tokens: 1 }],
  ["null-read", { tokens: 1, read: null }],
  ["bad-read-name", { tokens: 1, read: { name: "bad.op", input: {} } }],
  ["both-read-and-proposals", { tokens: 1, read: { name: "graph.schema", input: {} }, proposals: [] }],
  ["invalid-status", { tokens: 1, proposals: [], status: "done" }],
  ["missing-status", { tokens: 1, proposals: [] }],
  ["zero-tokens", { tokens: 0, proposals: [], status: "complete" }],
] as const) {
  void test(`agent rejects invalid turn (${label}) while keeping prior intents`, async () => {
    const fx = makeMdFixture();
    let step = 0;
    const k = makeK(({ inventory, observation }) => {
      if (++step === 1) return Promise.resolve(readDoc);
      if (step === 2) {
        return Promise.resolve({
          tokens: 1,
          status: "continue",
          proposals: [reqProp(kindOf(inventory, "requirement"), "R-KEEP", firstId(observation))],
        });
      }
      return Promise.resolve(badTurn as unknown as Turn);
    });
    await k.start();
    try {
      const rep = (await k.use(operations, (ops) =>
        ops.invoke("fill.run", { source: { kind: "git-repo", path: fx.dir }, budget: { maxTurns: 4 } }),
      )) as Report;
      assert.equal(rep.value.status, "partial");
      assert.equal(rep.value.producers.at(-1)?.nodes, 1);
      assert.ok(rep.value.problems.some((p) => p.message.startsWith("Invalid agent turn:")));
    } finally {
      await k.stop();
      fx.cleanup();
    }
  });
}

void test("agent drops malformed proposals and returns read validation errors in observation", async () => {
  const fx = makeMdFixture();
  let [step, seenErr] = [0, ""];
  const k = makeK(({ inventory, observation }) => {
    if (++step === 1) return Promise.resolve(readDoc);
    if (step === 2) {
      const [id, rk] = [firstId(observation), kindOf(inventory, "requirement")];
      const cit = { id, lineStart: 1, lineEnd: 1 };
      const proposals = [
        reqProp(rk, "R-GOOD", id),
        {},
        { fact: { intent: "entity", entityKind: rk, ref: "no-fields" }, citation: cit },
        { fact: { intent: "bogus", fromKind: rk, toKind: rk }, citation: cit },
        { fact: { intent: "relation", fromKind: rk, toKind: rk }, citation: cit },
        reqProp(rk, "R-SPAN", id, 101),
      ];
      return Promise.resolve({ tokens: 1, status: "continue", proposals: proposals as unknown as [] });
    }
    if (step === 3) return Promise.resolve({ tokens: 1, read: { name: "graph.search", input: { limit: 101 } } });
    const err = (observation as { error?: unknown } | undefined)?.error;
    seenErr = typeof err === "string" ? err : "";
    return Promise.resolve({ tokens: 1, status: "complete", proposals: [] });
  });
  await k.start();
  try {
    const rep = (await k.use(operations, (ops) =>
      ops.invoke("fill.run", { source: { kind: "git-repo", path: fx.dir }, budget: { maxTurns: 5 } }),
    )) as Report;
    assert.equal(rep.value.status, "partial");
    assert.equal(rep.value.producers.at(-1)?.nodes, 1);
    assert.ok(seenErr.length > 0);
    assert.ok(rep.value.problems.some((p) => p.message.startsWith("Agent graph read failed:")));
  } finally {
    await k.stop();
    fx.cleanup();
  }
});

type IdOut = { value: { entity: { id: string } } };
async function seedSyntheticNodes(ops: Operations, dir: string): Promise<string[]> {
  const sha = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const [source, verifiedAt] = [path.basename(dir), "2026-12-20T00:00:00.000Z"];
  const ev = {
    source,
    path: "README.md",
    lineStart: 5,
    lineEnd: 5,
    commitSha: sha,
    digest: "0".repeat(64),
    verifiedAt,
  };
  await ops.invoke("fill.run", { source: { kind: "git-repo", path: dir }, producers: ["repo", "markdown"] });
  const svc = (await ops.invoke("service.upsert", { requestId: "svc", name: "App" })) as IdOut;
  const base = { fillMode: "agent", evidence: ev };
  const cmpIn = { requestId: "fc", ownerId: svc.value.entity.id, name: "s", title: "S", componentKind: "plugin" };
  const cmp = (await ops.invoke("component.upsert", { ...cmpIn, description: "Agent text", ...base })) as IdOut;
  const docIn = { requestId: "fd", identifier: "fd", kind: "note", title: "F", content: "A", path: "README.md" };
  const doc = (await ops.invoke("document.upsert", { ...docIn, sourceRef: `${sha}:README.md:5-5`, ...base })) as IdOut;
  return [cmp.value.entity.id, doc.value.entity.id];
}
void test("agent refuses to cite synthetic nodes from previous agent runs", async () => {
  const fx = makeMdFixture();
  let fakeIds: string[] = [];
  const k = makeK(({ inventory }) =>
    Promise.resolve({
      tokens: 1,
      status: "complete",
      proposals: fakeIds.map((id, i) => reqProp(kindOf(inventory, "requirement"), `R-FAKE-${String(i)}`, id)),
    }),
  );
  await k.start();
  try {
    await k.use(operations, async (ops) => {
      fakeIds = await seedSyntheticNodes(ops, fx.dir);
      const rep = (await ops.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["agent"],
        budget: { maxTurns: 2 },
      })) as Report;
      assert.equal(rep.value.status, "partial");
      assert.equal(rep.value.producers.at(-1)?.nodes, 0);
    });
  } finally {
    await k.stop();
    fx.cleanup();
  }
});

void test("executableAgentRunner rejects invalid turn envelopes explicitly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-exec-val-"));
  const runCase = async (body: string, pattern: RegExp) => {
    const script = path.join(dir, "runner.sh");
    fs.writeFileSync(script, `#!/bin/sh\ncat >/dev/null\nprintf '%s' '${body}'\n`, { mode: 0o700 });
    const req = {
      requestId: "r1",
      prompt: "",
      index: "",
      inventory: { kinds: [], observed: {} },
      observation: undefined,
      remainingTokens: 10,
      signal: new AbortController().signal,
    };
    await assert.rejects(() => executableAgentRunner(script)(req), pattern);
  };
  try {
    await runCase("not-json", /invalid JSON/);
    await runCase('{"tokens":5}', /Invalid fill agent runner result/);
    await runCase('{"tokens":5,"read":null}', /Invalid fill agent runner result/);
    await runCase('{"tokens":5,"proposals":[],"status":"done"}', /Invalid fill agent runner result/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
