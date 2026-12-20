import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { makeK, makeMdFixture } from "./fill-agent-fixture.ts";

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

const parseInv = (text: string) => (JSON.parse(text) as { inventory: Inv }).inventory;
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

for (const [label, rel, standalone] of [
  [". combined", ".", false],
  [". standalone", ".", true],
  [".. standalone", "..", true],
] as const) {
  void test(`agent resolves relative source.path (${label})`, async () => {
    const fx = makeMdFixture();
    const runDir = rel === ".." ? path.join(fx.dir, "sub") : fx.dir;
    if (rel === "..") fs.mkdirSync(runDir);
    let inv: Inv | undefined;
    const k = makeK(({ input }) => {
      if (input.kind === "text") {
        inv = parseInv(input.text);
        return Promise.resolve({
          output: { kind: "toolCall", callId: "c1", name: "graph.search", input: { type: "document", query: "README" } },
          usage: { kind: "reported", totalTokens: 1 },
        });
      }
      const text = JSON.stringify({
        status: "complete",
        proposals: [reqProp(kindOf(inv ?? { kinds: [] }, "requirement"), "R-1", firstId(input.value))],
      });
      return Promise.resolve({ output: { kind: "text", text }, usage: { kind: "reported", totalTokens: 1 } });
    });
    await k.start();
    try {
      await withCwd(runDir, () =>
        k.use(operations, async (ops) => {
          const src = { kind: "git-repo", path: rel };
          if (standalone) await ops.invoke("fill.run", { source: src, producers: ["repo", "markdown"] });
          const producers = standalone ? ["agent"] : ["repo", "markdown", "agent"];
          const rep = (await ops.invoke("fill.run", { source: src, producers })) as Report;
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

for (const [label, badText] of [
  ["not-json", "not-json"],
  ["empty-object", "{}"],
  ["invalid-status", '{"proposals":[],"status":"done"}'],
  ["missing-status", '{"proposals":[]}'],
  ["forbids-tokens-field", '{"tokens":5,"proposals":[],"status":"complete"}'],
] as const) {
  void test(`agent rejects invalid response (${label}) while keeping prior intents`, async () => {
    const fx = makeMdFixture();
    let step = 0;
    let inv: Inv | undefined;
    const k = makeK(({ input }) => {
      step++;
      if (step === 1 && input.kind === "text") {
        inv = parseInv(input.text);
        return Promise.resolve({
          output: { kind: "toolCall", callId: "c1", name: "graph.search", input: { type: "document", query: "README" } },
          usage: { kind: "reported", totalTokens: 2 },
        });
      }
      if (step === 2 && input.kind === "toolResult") {
        const text = JSON.stringify({
          status: "continue",
          proposals: [reqProp(kindOf(inv ?? { kinds: [] }, "requirement"), "R-KEEP", firstId(input.value))],
        });
        return Promise.resolve({ output: { kind: "text", text }, usage: { kind: "reported", totalTokens: 2 } });
      }
      return Promise.resolve({ output: { kind: "text", text: badText }, usage: { kind: "reported", totalTokens: 2 } });
    });
    await k.start();
    try {
      const rep = (await k.use(operations, (ops) =>
        ops.invoke("fill.run", {
          source: { kind: "git-repo", path: fx.dir },
          producers: ["repo", "markdown", "agent"],
          budget: { maxTurns: 4 },
        }),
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

void test("agent drops malformed proposals and returns read validation errors in toolResult", async () => {
  const fx = makeMdFixture();
  let [step, seenErr] = [0, ""];
  let inv: Inv | undefined;
  const k = makeK(({ input }) => {
    step++;
    if (step === 1 && input.kind === "text") {
      inv = parseInv(input.text);
      return Promise.resolve({
        output: { kind: "toolCall", callId: "c1", name: "graph.search", input: { type: "document", query: "README" } },
        usage: { kind: "reported", totalTokens: 1 },
      });
    }
    if (step === 2 && input.kind === "toolResult") {
      const [id, rk] = [firstId(input.value), kindOf(inv ?? { kinds: [] }, "requirement")];
      const cit = { id, lineStart: 1, lineEnd: 1 };
      const proposals = [
        reqProp(rk, "R-GOOD", id),
        {},
        { fact: { intent: "entity", entityKind: rk, ref: "no-fields" }, citation: cit },
        { fact: { intent: "bogus", fromKind: rk, toKind: rk }, citation: cit },
        { fact: { intent: "relation", fromKind: rk, toKind: rk }, citation: cit },
        reqProp(rk, "R-SPAN", id, 101),
      ];
      return Promise.resolve({
        output: { kind: "text", text: JSON.stringify({ status: "continue", proposals }) },
        usage: { kind: "reported", totalTokens: 1 },
      });
    }
    if (step === 3) {
      return Promise.resolve({
        output: { kind: "toolCall", callId: "c2", name: "graph.search", input: { limit: 101 } },
        usage: { kind: "reported", totalTokens: 1 },
      });
    }
    const err = input.kind === "toolResult" ? (input.value as { error?: unknown }).error : undefined;
    seenErr = typeof err === "string" ? err : "";
    return Promise.resolve({
      output: { kind: "text", text: JSON.stringify({ status: "complete", proposals: [] }) },
      usage: { kind: "reported", totalTokens: 1 },
    });
  });
  await k.start();
  try {
    const rep = (await k.use(operations, (ops) =>
      ops.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["repo", "markdown", "agent"],
        budget: { maxTurns: 5 },
      }),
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
  const k = makeK(({ input }) => {
    const inv = input.kind === "text" ? parseInv(input.text) : { kinds: [] };
    const text = JSON.stringify({
      status: "complete",
      proposals: fakeIds.map((id, i) => reqProp(kindOf(inv, "requirement"), `R-FAKE-${String(i)}`, id)),
    });
    return Promise.resolve({ output: { kind: "text", text }, usage: { kind: "reported", totalTokens: 1 } });
  });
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
