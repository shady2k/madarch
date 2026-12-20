import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { makeK, makeMdFixture, type MockTurnFn } from "./fill-agent-fixture.ts";

type Inv = { kinds: { kind: string; schema: { prefix?: string }; observedCount?: number }[] };

function parseInv(text: string): Inv {
  const parsed = JSON.parse(text) as { inventory: Inv };
  return parsed.inventory;
}

function codeLink(
  known: (prefix: string) => string,
  citation: { id: string; lineStart: number; lineEnd: number },
  repo: string,
) {
  return {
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
  };
}

function proposals(known: (prefix: string) => string, id: string, repo: string) {
  const citation = { id, lineStart: 1, lineEnd: 1 };
  const entity = (kind: string, ref: string, fields: Record<string, unknown>) => ({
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

function mockRunner(repo: string): MockTurnFn {
  let inv: Inv | undefined;
  return ({ input }) => {
    if (input.kind === "text") {
      inv = parseInv(input.text);
      assert.ok(inv.kinds.find(({ schema }) => schema.prefix === "document")?.observedCount);
      return Promise.resolve({
        output: {
          kind: "toolCall",
          callId: "c1",
          name: "graph.search",
          input: { type: "document", query: "README" },
        },
        usage: { kind: "reported", totalTokens: 5 },
      });
    }
    const known = (prefix: string) => {
      const found = inv?.kinds.find(({ schema }) => schema.prefix === prefix);
      assert.ok(found, prefix);
      return found.kind;
    };
    const { items } = input.value as { items: { id: string }[] };
    const id = items[0]?.id;
    assert.ok(id);
    return Promise.resolve({
      output: { kind: "text", text: JSON.stringify({ status: "complete", proposals: proposals(known, id, repo) }) },
      usage: { kind: "reported", totalTokens: 5 },
    });
  };
}

void test("agent reads deterministic sources and fills semantic gaps through owner operations", async () => {
  const fx = makeMdFixture();
  const k = makeK(mockRunner(path.basename(fx.dir)));
  await k.start();
  try {
    await k.use(operations, async (ops) => {
      const report = (await ops.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["repo", "markdown", "db-schema", "agent"],
        budget: { maxTurns: 4, maxTokens: 20 },
      })) as {
        value: {
          status: string;
          producers: { producerId: string; nodes: number; edges: number }[];
          problems: unknown[];
        };
      };
      assert.equal(report.value.status, "completed", JSON.stringify(report.value.problems));
      const agent = report.value.producers.at(-1);
      assert.deepEqual([agent?.producerId, agent?.nodes, agent?.edges], ["agent", 5, 1]);
      const term = (await ops.invoke("glossary-term.resolve", { identifier: "graph" })) as {
        entity: { definition: string; fillMode: string };
      };
      assert.deepEqual([term.entity.definition, term.entity.fillMode], ["Nodes.", "deterministic"]);
      const req = (await ops.invoke("requirement.resolve", { identifier: "R-1" })) as {
        entity: { evidence: { path: string; digest: string; lineStart: number } };
      };
      assert.equal(req.entity.evidence.path, "README.md");
      assert.equal(req.entity.evidence.lineStart, 5);
      assert.match(req.entity.evidence.digest, /^[a-f0-9]{64}$/);
    });
  } finally {
    await k.stop();
    fx.cleanup();
  }
});

for (const [label, budgets, cost] of [
  ["turn", { maxTurns: 1, maxTokens: 10 }, 1],
  ["token", { maxTurns: 4, maxTokens: 2 }, 2],
] as const) {
  void test(`agent exhausts its ${label} budget with a partial result`, async () => {
    const fx = makeMdFixture();
    let calls = 0;
    const k = makeK(({ maxTotalTokens }) => {
      calls++;
      assert.equal(maxTotalTokens, budgets.maxTokens);
      return Promise.resolve({
        output: { kind: "toolCall", callId: `c${String(calls)}`, name: "graph.search", input: {} },
        usage: { kind: "reported", totalTokens: cost },
      });
    });
    await k.start();
    try {
      const report = (await k.use(operations, (ops) =>
        ops.invoke("fill.run", {
          source: { kind: "git-repo", path: fx.dir },
          producers: ["agent"],
          budget: budgets,
        }),
      )) as { value: { status: string; problems: { message: string }[] } };
      assert.equal(calls, 1);
      assert.equal(report.value.status, "partial");
      assert.match(report.value.problems[0]?.message ?? "", new RegExp(label, "i"));
    } finally {
      await k.stop();
      fx.cleanup();
    }
  });
}

void test("agent times out a stalled provider and signals it to stop", async () => {
  const fx = makeMdFixture();
  let signal: AbortSignal | undefined;
  const k = makeK((turn) => {
    signal = turn.signal;
    return new Promise((_, reject) => {
      turn.signal.addEventListener("abort", () => {
        reject(new Error("aborted"));
      });
    });
  });
  await k.start();
  try {
    const report = (await k.use(operations, (ops) =>
      ops.invoke("fill.run", {
        source: { kind: "directory", path: fx.dir },
        producers: ["agent"],
        budget: { timeoutMs: 250 },
      }),
    )) as { value: { status: string } };
    assert.ok(signal?.aborted);
    assert.equal(report.value.status, "cancelled");
  } finally {
    await k.stop();
    fx.cleanup();
  }
});

type AdrItem = { id: string; decision: string; fillMode: string; context: string; status: string };
type RelOut = { value: { unchanged?: boolean; relation: { note: string; fillMode: string } } };
async function assertAdrPreserved(ops: Operations, dir: string) {
  const rep = (await ops.invoke("fill.run", {
    source: { kind: "git-repo", path: dir },
    producers: ["repo", "markdown", "db-schema", "agent"],
  })) as { value: { producers: { nodes: number }[] } };
  assert.equal(rep.value.producers.at(-1)?.nodes, 0);
  const adr = ((await ops.invoke("adr.list", {})) as { items: AdrItem[] }).items[0];
  assert.ok(adr);
  assert.deepEqual([adr.status, adr.context, adr.decision, adr.fillMode], ["accepted", "C.", "D.", "deterministic"]);
  const docId = ((await ops.invoke("document.list", {})) as { items: { id: string }[] }).items[0]?.id ?? "";
  const link = { requestId: "dl", relationType: "decides", fromId: adr.id, toId: docId, note: "det" };
  await ops.invoke("adr.relation.link", { ...link, fillMode: "deterministic" });
  const upd = (await ops.invoke("adr.update", {
    requestId: "au",
    id: adr.id,
    patch: { decision: "X", fillMode: "agent" },
  })) as { value: { unchanged?: boolean } };
  assert.equal(upd.value.unchanged, true);
  const rel = (await ops.invoke("adr.relation.link", {
    ...link,
    requestId: "al",
    note: "ag",
    fillMode: "agent",
  })) as RelOut;
  assert.deepEqual([rel.value.unchanged, rel.value.relation.note, rel.value.relation.fillMode], [
    true,
    "det",
    "deterministic",
  ]);
}

function adrRunner(): MockTurnFn {
  let inv: Inv | undefined;
  return ({ input }) => {
    if (input.kind === "text") {
      inv = parseInv(input.text);
      return Promise.resolve({
        output: { kind: "toolCall", callId: "c1", name: "graph.search", input: { type: "document", query: "ADR" } },
        usage: { kind: "reported", totalTokens: 1 },
      });
    }
    const adr = inv?.kinds.find(({ schema }) => schema.prefix === "adr");
    const doc = input.value as { items?: { id: string }[] };
    const fields = { identifier: "docs/adr/adr-0001", title: "ADR", status: "rejected", context: "N", decision: "N" };
    const fact = { intent: "entity" as const, entityKind: adr?.kind ?? "", ref: "adr", fields };
    const text = JSON.stringify({
      status: "complete",
      proposals: [{ fact, citation: { id: doc.items?.[0]?.id ?? "", lineStart: 1, lineEnd: 1 } }],
    });
    return Promise.resolve({ output: { kind: "text", text }, usage: { kind: "reported", totalTokens: 1 } });
  };
}

void test("agent preserves deterministic ADR fields and relations", async () => {
  const fx = makeMdFixture();
  const k = makeK(adrRunner());
  await k.start();
  try {
    await k.use(operations, (ops) => assertAdrPreserved(ops, fx.dir));
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
