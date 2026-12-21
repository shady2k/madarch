import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAiWiring } from "../apps/madarch/src/ai.ts";
import { buildRuntimeWiring } from "../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import { assertLedger } from "./ai-wire-ledger.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { makeMdFixture } from "./fill-md-fixture.ts";
type Scenario = "success" | "nested" | "range" | "undeclared" | "no graph" | "http error" | "bad payload" | "overspend";
type Fn = { name: string; parameters: { properties: Record<string, unknown>; required?: string[] } };
type Input = {
  max_completion_tokens: number;
  messages: { role: string; content: string; tool_call_id?: string }[];
  tools: { function: Fn }[];
};
const ws = "ai-wire-fixture";
const marker = "fake-private-gateway-message";
const fakeKey = "app-wire-test-key";
const usage = { total_tokens: 16, prompt_tokens: 13, completion_tokens: 3 };
const call = (name: string, args: unknown, id: string) => ({
  content: null,
  tool_calls: [
    { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } },
  ],
});
function consume(req: Input, id: string): unknown {
  const message = req.messages.at(-1);
  assert.deepEqual([message?.role, message?.tool_call_id], ["tool", id]);
  return JSON.parse(message?.content ?? "null") as unknown;
}
function first(req: Input, mode: Scenario, doc: string) {
  const graph = new Map(req.tools.map(({ function: fn }) => [fn.name, fn.parameters]));
  assert.deepEqual([...graph.keys()].sort(), ["graph_schema", "graph_search", "graph_show", "graph_text"]);
  assert.deepEqual(graph.get("graph_text")?.required, ["id"]);
  assert.ok(graph.get("graph_text")?.properties.lineEnd);
  assert.ok(graph.get("graph_search")?.properties.fields);
  if (mode === "range") return call("graph_text", { id: doc, lineStart: 2, lineEnd: 1 }, "read-range");
  if (mode === "undeclared") return call(marker, {}, "bad-name");
  if (mode === "bad payload") return call("graph_text", "invalid JSON", "bad-json");
  return call(
    "graph_search",
    { type: "document", fields: { title: mode === "nested" ? { bad: "README" } : "README" } },
    "search",
  );
}
function proposal(req: Input, doc: string) {
  const { text } = consume(req, "text") as { text: string };
  assert.ok(text.includes("The graph stores nodes"));
  const prompt = req.messages.find((m) => m.role === "user");
  const inv = JSON.parse(prompt?.content ?? "null") as {
    inventory: { kinds: { kind: string; schema: { prefix: string } }[] };
  };
  const service = inv.inventory.kinds.find((k) => k.schema.prefix === "service");
  assert.ok(service);
  return {
    content: JSON.stringify({
      status: "complete",
      proposals: [
        {
          fact: { intent: "entity", ref: "service", entityKind: service.kind, fields: { name: "Wire Service" } },
          citation: { id: doc, lineStart: 1, lineEnd: 1 },
        },
      ],
    }),
  };
}
function startMock(mode: Scenario, docId: () => string) {
  const hits: Input[] = [];
  let failure: unknown;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      try {
        assert.equal(req.headers.get("x-should-not-pass"), null);
        assert.equal(req.headers.get("authorization"), `Bearer ${fakeKey}`);
        const input = (await req.json()) as Input;
        hits.push(input);
        if (mode === "http error")
          return Response.json({ error: { message: marker } }, { status: 502, headers: { "x-fixture-info": marker } });
        const message = mockMessage(input, hits.length, mode, docId());
        return Response.json({ choices: [{ message }], usage });
      } catch (err) {
        failure = err;
        return Response.json({}, { status: 500 });
      }
    },
  });
  return {
    hits,
    assertWire: () => {
      assert.equal(failure, undefined);
    },
    baseURL: new URL("v1", server.url).href,
    stop: () => server.stop(true),
  };
}
function mockMessage(req: Input, n: number, mode: Scenario, doc: string) {
  if (n === 1 && mode === "overspend") return call("graph_schema", {}, "schema");
  if (n === 1) return first(req, mode, doc);
  if (n === 2) {
    const result = consume(req, "search") as { items: { id: string }[] };
    assert.equal(result.items[0]?.id, doc);
    return call("graph_text", { id: doc }, "text");
  }
  assert.equal(n, 3);
  return proposal(req, doc);
}
function driverWiring(host: ReturnType<typeof readHost>, baseURL: string) {
  const profile = {
    id: "fixture",
    model: "scripted",
    baseURL,
    apiKeyRef: "MADARCH_AI_WIRE_TEST_KEY",
    defaultHeaders: { "x-should-not-pass": marker },
  };
  const policy = { workspaceId: ws, enabled: true, profileId: profile.id, driverId: "openai-compatible" };
  return buildAiWiring(host, undefined, {
    MADARCH_AI_PROFILES: JSON.stringify([profile]),
    MADARCH_AI_POLICIES: JSON.stringify([policy]),
  });
}
function kernelFor(mode: Scenario, baseURL: string) {
  const permissions = [
    "ai.use",
    "fill.read",
    "fill.write",
    ...["service", "document", "repository", "file"].flatMap((p) => [`${p}.read`, `${p}.write`]),
  ];
  if (mode !== "no graph") permissions.push("graph.read");
  const host = readHost({
    MADARCH_HOST_ACCESS: JSON.stringify({
      workspaceId: ws,
      principal: { id: "local-test" },
      revision: "1",
      permissions,
    }),
  });
  const { g, start, ops } = buildRuntimeWiring(host, "memory", false);
  const ai = driverWiring(host, baseURL);
  return createKernel({
    plugins: [...ai.plugins, ...g.plugins, ...start.plugins, ops],
    grants: {
      ...ai.grants,
      ...g.grants,
      ...start.grants,
      operations: { read: [...g.opReads, ...start.opReads], provide: ["operations", "operations.registry"] },
    },
  });
}
const budget = { maxTokens: 24_000, maxTurns: 4 };
async function exercise(ops: Operations, mode: Scenario, setDoc: (id: string) => void, requests: () => number) {
  const source = { kind: "git-repo" };
  const def = (await ops.invoke("fill.run", { source })) as { value: { nodesWritten: number } };
  assert.ok(def.value.nodesWritten > 0);
  assert.equal(requests(), 0);
  if (mode !== "no graph") {
    const { items } = (await ops.invoke("graph.search", { type: "document", fields: { title: "README" } })) as {
      items: { id: string }[];
    };
    assert.ok(items[0]);
    setDoc(items[0].id);
  }
  const result = (await ops.invoke("fill.run", {
    source,
    requestId: mode,
    producers: ["agent"],
    budget: mode === "overspend" ? { ...budget, maxTokens: 5 } : budget,
  })) as {
    value: { nodesWritten: number; status: string; problems: unknown[] };
  };
  const expected = mode === "success" ? 1 : 0;
  assert.equal(result.value.nodesWritten, expected, JSON.stringify(result));
  assert.equal(((await ops.invoke("service.list", {})) as { items: unknown[] }).items.length, expected);
  assert.doesNotMatch(JSON.stringify([result, await ops.invoke("fill.status", {})]), new RegExp(marker));
  return result;
}
async function assertOutcome(
  k: ReturnType<typeof kernelFor>,
  mock: ReturnType<typeof startMock>,
  mode: Scenario,
  result: Awaited<ReturnType<typeof exercise>>,
) {
  mock.assertWire();
  const expectedLimits =
    mode === "success" ? [24_000, 23_984, 23_968] : mode === "no graph" ? [] : [mode === "overspend" ? 5 : 24_000];
  assert.deepEqual(
    mock.hits.map((req) => req.max_completion_tokens),
    expectedLimits,
  );
  if (mode === "overspend") {
    assert.equal(result.value.status, "partial");
    assert.match(JSON.stringify(result.value.problems), /token budget/i);
    await assertLedger(k, mode, ws, budget.maxTokens, usage.total_tokens);
  }
  if (mode === "http error" || mode === "bad payload")
    await assertLedger(k, mode, ws, budget.maxTokens, usage.total_tokens);
}
for (const mode of [
  "success",
  "nested",
  "range",
  "undeclared",
  "no graph",
  "http error",
  "bad payload",
  "overspend",
] as const) {
  void test(`app fill + official driver + HTTP gateway: ${mode}`, async () => {
    const fx = makeMdFixture();
    const prev = process.env.MADARCH_FILL_SOURCE_ROOT;
    const previousKey = process.env.MADARCH_AI_WIRE_TEST_KEY;
    process.env.MADARCH_AI_WIRE_TEST_KEY = fakeKey;
    process.env.MADARCH_FILL_SOURCE_ROOT = fx.dir;
    let doc = "";
    const mock = startMock(mode, () => doc);
    const k = kernelFor(mode, mock.baseURL);
    try {
      await k.start();
      const result = await k.use(operations, (ops) =>
        exercise(
          ops,
          mode,
          (id) => {
            doc = id;
          },
          () => mock.hits.length,
        ),
      );
      await assertOutcome(k, mock, mode, result);
    } finally {
      await k.stop();
      await mock.stop();
      if (prev === undefined) delete process.env.MADARCH_FILL_SOURCE_ROOT;
      else process.env.MADARCH_FILL_SOURCE_ROOT = prev;
      if (previousKey === undefined) delete process.env.MADARCH_AI_WIRE_TEST_KEY;
      else process.env.MADARCH_AI_WIRE_TEST_KEY = previousKey;
      fx.cleanup();
    }
  });
}
