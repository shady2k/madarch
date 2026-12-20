import assert from "node:assert/strict";
import { test } from "node:test";
import { AiError, aiProvider, type AiProvider } from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOpenAiCompatible, DEFAULT_OPENAI_DRIVER_ID } from "../plugins/ai/openai-compatible/src/index.ts";

const jsonResp = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const toolReply = (name: string, args: string, total = 15) =>
  jsonResp({
    id: "cmpl-1",
    object: "chat.completion",
    created: 1,
    model: "qwen4",
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_1", type: "function", function: { name, arguments: args } }],
        },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: total - 10, total_tokens: total },
  });

const textReply = () =>
  jsonResp({
    id: "cmpl-2",
    object: "chat.completion",
    created: 2,
    model: "qwen4",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "done" } }],
  });

type ToolReq = {
  tools?: {
    function: { name: string; parameters?: { required?: string[]; properties?: Record<string, { type?: string }> } };
  }[];
};

function argsFromSchema(req: ToolReq): { name: string; args: Record<string, unknown> } {
  const fn = req.tools?.[0]?.function;
  assert.ok(fn?.parameters);
  const { required = [], properties = {} } = fn.parameters;
  assert.ok(required.length > 0);
  const args = Object.fromEntries(required.map((k) => [k, properties[k]?.type === "integer" ? 1 : `val-${k}`]));
  return { name: fn.name, args };
}

function makeMockFetch(seenAuth: string[], onCall: () => number): typeof fetch {
  const fn = (_input: unknown, init?: RequestInit) => {
    seenAuth.push(new Headers(init?.headers).get("authorization") ?? "");
    const raw = typeof init?.body === "string" ? init.body : "{}";
    const body = JSON.parse(raw) as ToolReq;
    if (onCall() === 1) {
      const { name, args } = argsFromSchema(body);
      return Promise.resolve(toolReply(name, JSON.stringify(args)));
    }
    return Promise.resolve(textReply());
  };
  return fn as unknown as typeof fetch;
}

const SHOW_TOOL = {
  name: "graph.show",
  description: "Show node by ID",
  parameters: {
    type: "object",
    properties: { id: { type: "string", minLength: 1 } },
    required: ["id"],
    additionalProperties: false,
  },
};

async function exerciseSession(provider: AiProvider, getCalls: () => number, seenAuth: string[]): Promise<void> {
  const s = await provider.open(
    { profileId: "axonhub", instructions: "Be concise.", tools: [SHOW_TOOL] },
    new AbortController().signal,
  );
  try {
    const denseText = "функция_проверки(".repeat(40);
    await assert.rejects(
      () => s.turn({ kind: "text", text: denseText }, { maxTotalTokens: 500 }, new AbortController().signal),
      (err: unknown) =>
        err instanceof AiError &&
        err.code === "unsupported_budget" &&
        err.usage?.kind === "reported" &&
        err.usage.totalTokens === 0,
    );
    assert.equal(getCalls(), 0);
    const t1 = await s.turn({ kind: "text", text: "find" }, { maxTotalTokens: 1000 }, new AbortController().signal);
    assert.deepEqual(t1.output, { kind: "toolCall", callId: "call_1", name: "graph.show", input: { id: "val-id" } });
    assert.deepEqual(t1.usage, { kind: "reported", totalTokens: 15, inputTokens: 10, outputTokens: 5 });
    const t2 = await s.turn(
      { kind: "toolResult", callId: "call_1", value: { node: {} } },
      { maxTotalTokens: 1000 },
      new AbortController().signal,
    );
    assert.deepEqual([t2.output, t2.usage], [{ kind: "text", text: "done" }, { kind: "unknown" }]);
    assert.deepEqual(seenAuth, ["Bearer sk-secret-from-host", "Bearer sk-secret-from-host"]);
  } finally {
    await s.close();
  }
}

async function assertUnsupportedProfile(provider: AiProvider, getCalls: () => number): Promise<void> {
  const su = await provider.open(
    { profileId: "nobudget", instructions: "hi", tools: [] },
    new AbortController().signal,
  );
  try {
    await assert.rejects(
      () => su.turn({ kind: "text", text: "hi" }, { maxTotalTokens: 5000 }, new AbortController().signal),
      (err: unknown) => err instanceof AiError && err.code === "unsupported_budget",
    );
    assert.equal(getCalls(), 2);
  } finally {
    await su.close();
  }
}

void test("openai-compatible driver forwards tool schemas, enforces byte-bound budget, and resolves host secret", async () => {
  const seenAuth: string[] = [];
  let calls = 0;
  const drvToken = aiProvider(DEFAULT_OPENAI_DRIVER_ID);
  const k = createKernel({
    plugins: [
      createOpenAiCompatible({
        profiles: [
          { id: "axonhub", baseURL: "http://127.0.0.1:4000/v1", model: "qwen4", apiKeyRef: "AXON_KEY" },
          {
            id: "nobudget",
            baseURL: "http://127.0.0.1:4000/v1",
            model: "qwen4",
            allowNoKey: true,
            tokenBudgetMode: "unsupported",
          },
        ],
        resolveSecret: (ref) => (ref === "AXON_KEY" ? "sk-secret-from-host" : undefined),
        fetch: makeMockFetch(seenAuth, () => ++calls),
      }),
    ],
    grants: { [`ai.${DEFAULT_OPENAI_DRIVER_ID}`]: { read: [], provide: [drvToken.name] } },
  });
  await k.start();
  try {
    await k.use(drvToken, async (provider) => {
      await exerciseSession(provider, () => calls, seenAuth);
      await assertUnsupportedProfile(provider, () => calls);
    });
  } finally {
    await k.stop();
  }
});

void test("openai-compatible driver rejects undeclared tool call while preserving usage", async () => {
  const mockFetch = (() => Promise.resolve(toolReply("shell.exec", "{}", 20))) as unknown as typeof fetch;
  const drvToken = aiProvider(DEFAULT_OPENAI_DRIVER_ID);
  const k = createKernel({
    plugins: [
      createOpenAiCompatible({
        profiles: [{ id: "local", baseURL: "http://127.0.0.1:4000/v1", model: "qwen4", allowNoKey: true }],
        fetch: mockFetch,
      }),
    ],
    grants: { [`ai.${DEFAULT_OPENAI_DRIVER_ID}`]: { read: [], provide: [drvToken.name] } },
  });
  await k.start();
  try {
    await k.use(drvToken, async (provider) => {
      const s = await provider.open(
        { profileId: "local", instructions: "hi", tools: [] },
        new AbortController().signal,
      );
      try {
        await assert.rejects(
          () => s.turn({ kind: "text", text: "go" }, { maxTotalTokens: 500 }, new AbortController().signal),
          (err: unknown) =>
            err instanceof AiError &&
            err.code === "provider_error" &&
            err.usage?.kind === "reported" &&
            err.usage.totalTokens === 20,
        );
      } finally {
        await s.close();
      }
    });
  } finally {
    await k.stop();
  }
});
