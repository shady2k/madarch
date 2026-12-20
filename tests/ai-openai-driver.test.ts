import assert from "node:assert/strict";
import { test } from "node:test";
import { AiError, aiProvider } from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOpenAiCompatible, DEFAULT_OPENAI_DRIVER_ID } from "../plugins/ai/openai-compatible/src/index.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function toolReply() {
  return jsonResponse({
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
          tool_calls: [{ id: "call_1", type: "function", function: { name: "graph.search", arguments: '{"query":"auth"}' } }],
        },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}

function textReply() {
  return jsonResponse({
    id: "cmpl-2",
    object: "chat.completion",
    created: 2,
    model: "qwen4",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "done" } }],
  });
}

function makeMockFetch(seenAuth: string[], onCall: () => number): typeof fetch {
  return ((_input: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seenAuth.push(headers.get("authorization") ?? "");
    return Promise.resolve(onCall() === 1 ? toolReply() : textReply());
  }) as typeof fetch;
}

void test("openai-compatible driver resolves host secret, handles tool calls, usage, and enforces budget", async () => {
  const seenAuth: string[] = [];
  let calls = 0;
  const drvToken = aiProvider(DEFAULT_OPENAI_DRIVER_ID);
  const k = createKernel({
    plugins: [
      createOpenAiCompatible({
        profiles: [{ id: "axonhub", baseURL: "http://127.0.0.1:4000/v1", model: "qwen4", apiKeyRef: "AXON_KEY" }],
        resolveSecret: (ref) => (ref === "AXON_KEY" ? "sk-secret-from-host" : undefined),
        fetch: makeMockFetch(seenAuth, () => ++calls),
      }),
    ],
    grants: { [`ai.${DEFAULT_OPENAI_DRIVER_ID}`]: { read: [], provide: [drvToken.name] } },
  });
  await k.start();
  try {
    await k.use(drvToken, async (provider) => {
      const s = await provider.open(
        { profileId: "axonhub", instructions: "Be concise.", tools: [{ name: "graph.search", description: "Search" }] },
        new AbortController().signal,
      );
      try {
        await assert.rejects(
          () => s.turn({ kind: "text", text: "hi" }, { maxTotalTokens: 10 }, new AbortController().signal),
          (err: unknown) => err instanceof AiError && err.code === "unsupported_budget",
        );
        assert.equal(calls, 0);
        const t1 = await s.turn({ kind: "text", text: "find auth" }, { maxTotalTokens: 500 }, new AbortController().signal);
        assert.deepEqual(t1.output, { kind: "toolCall", callId: "call_1", name: "graph.search", input: { query: "auth" } });
        assert.deepEqual(t1.usage, { kind: "reported", totalTokens: 15, inputTokens: 10, outputTokens: 5 });
        const t2 = await s.turn({ kind: "toolResult", callId: "call_1", value: { items: [] } }, { maxTotalTokens: 500 }, new AbortController().signal);
        assert.deepEqual([t2.output, t2.usage], [{ kind: "text", text: "done" }, { kind: "unknown" }]);
        assert.deepEqual(seenAuth, ["Bearer sk-secret-from-host", "Bearer sk-secret-from-host"]);
      } finally {
        await s.close();
      }
    });
  } finally {
    await k.stop();
  }
});

void test("openai-compatible driver rejects undeclared tool call while preserving usage", async () => {
  const mockFetch = (() =>
    Promise.resolve(
      jsonResponse({
        id: "cmpl-bad",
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
              tool_calls: [{ id: "c1", type: "function", function: { name: "shell.exec", arguments: "{}" } }],
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }),
    )) as typeof fetch;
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
      const s = await provider.open({ profileId: "local", instructions: "hi", tools: [] }, new AbortController().signal);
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
