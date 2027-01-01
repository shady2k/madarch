import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AiError,
  type Ai,
  type AiErrorCode,
  type AiRunEvent,
  type AiToolExecutor,
} from "../packages/contracts/ai/src/index.ts";
import { McpOverAcpCaller } from "../plugins/ai/acp/node_modules/@agentclientprotocol/sdk/dist/v1/unstable/acp.js";
import type { MockAgentBehavior } from "./ai-acp-fixture.ts";
import { mkPrincipal, sig, TOOLS, withAcp } from "./ai-acp-helpers.ts";

const usageMeta = (sequence: number, totalTokens: number) => ({
  madarchUsage: { scope: "run", sequence, source: "acp", mode: "delta", totalTokens },
});
const multiStepBehavior =
  (secret: string): MockAgentBehavior =>
  async ({ client, mcpServerId, sessionId, notify }) => {
    const caller = new McpOverAcpCaller({ clientInfo: { name: "mock-agent", version: "1" } });
    const rd = await caller.request(
      client,
      mcpServerId,
      "tools/call",
      { name: "graph.read", arguments: { id: "doc-1" } },
      { sessionId },
    );
    assert.match(JSON.stringify(rd), /ok/);
    const wr = await caller.request(
      client,
      mcpServerId,
      "tools/call",
      { name: "entity.write", arguments: { name: "Svc", apiKey: secret } },
      { sessionId },
    );
    assert.match(JSON.stringify(wr), /ok/);
    await notify({
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "graph.read",
      status: "in_progress",
      rawInput: { id: "doc-1", secret },
    });
    await notify({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hidden thought" } });
    await notify({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "done Bearer abcdefgh12345678" },
    });
    await notify({ sessionUpdate: "usage_update", used: 10, size: 1000, _meta: usageMeta(1, 20) });
    return { stopReason: "end_turn", meta: usageMeta(2, 10) };
  };
function assertMultiStep(events: AiRunEvent[], seen: string[], secret: string) {
  assert.doesNotMatch(JSON.stringify([seen, events]), new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(events), /abcdefgh12345678/);
  assert.ok(events.every((e) => e.kind !== "thought"));
  const seqs = events.map((e) => e.sequence);
  assert.deepEqual(
    seqs,
    [...seqs].sort((a, b) => a - b),
  );
  assert.equal(events.filter((e) => e.kind === "completed").length, 1);
  assert.equal(
    events.find((e) => e.receipt),
    undefined,
  );
}
async function runMultiStep(ai: Ai, seen: string[], envs: NodeJS.ProcessEnv[], secret: string) {
  const [calls, events]: [string[], AiRunEvent[]] = [[], []];
  process.env.SUPER_SECRET_TEST_ENV = secret;
  try {
    const s = await ai.open(
      {
        runId: "acp-1",
        goal: "fill doc",
        context: { password: secret, apiKey: secret, ok: "yes" },
        tools: TOOLS,
        principal: mkPrincipal("acp-1"),
        executeTool: (c) => {
          calls.push(`${c.runId}:${c.tool}`);
          return Promise.resolve({ ok: true });
        },
      },
      sig(),
    );
    const res = await s.run(
      {
        onEvent: (e) => {
          events.push(e);
        },
      },
      sig(),
    );
    assert.deepEqual([res.outcome, res.usage.status, res.usage.totalTokens], ["completed", "complete", 30]);
    assert.deepEqual(calls, ["acp-1:graph.read", "acp-1:entity.write"]);
    assert.equal(envs[0]?.SUPER_SECRET_TEST_ENV, undefined);
    assertMultiStep(events, seen, secret);
    await s.close();
  } finally {
    delete process.env.SUPER_SECRET_TEST_ENV;
  }
}
void test("ACP multi-step run executes scoped MCP read/write, emits ordered events + audit receipt, and redacts secrets", async () => {
  const envs: NodeJS.ProcessEnv[] = [];
  const secret = "sk-supersecretkey1234567890";
  await withAcp(
    multiStepBehavior(secret),
    {
      captureEnv: (e) => {
        envs.push(e);
      },
    },
    (ai, mock) => runMultiStep(ai, mock.seenPrompts, envs, secret),
  );
});
const fallbackArgs = { "custom:key": [null, false, { count: 0 }] };
const fallbackBehavior: MockAgentBehavior = async ({ client, mcpServerId, sessionId }) => {
  const caller = new McpOverAcpCaller({ clientInfo: { name: "mock-agent", version: "1" } });
  const list = await caller.request(client, mcpServerId, "tools/list", {}, { sessionId });
  assert.match(JSON.stringify(list), /"additionalProperties":false/);
  const result = await caller.request(
    client,
    mcpServerId,
    "tools/call",
    { name: "graph.read", arguments: fallbackArgs },
    { sessionId },
  );
  assert.match(JSON.stringify(result), /ok/);
  return { stopReason: "end_turn" };
};
void test("ACP fallback carries JSON arguments for a tool without parameters", async () => {
  const runId = "acp-fallback";
  await withAcp(fallbackBehavior, {}, async (ai) => {
    const seen: Parameters<AiToolExecutor>[0]["args"][] = [];
    const session = await ai.open(
      {
        runId,
        goal: "read",
        tools: [{ name: "graph.read", description: "read", mode: "read" }],
        principal: mkPrincipal(runId),
        executeTool: (call) => {
          seen.push(call.args);
          return Promise.resolve({ ok: true });
        },
      },
      sig(),
    );
    try {
      await session.run({ onEvent: () => {} }, sig());
      assert.deepEqual(seen, [fallbackArgs]);
    } finally {
      await session.close();
    }
  });
});
async function assertOpenRejects(open: () => ReturnType<Ai["open"]>, code: AiErrorCode): Promise<void> {
  let session: Awaited<ReturnType<Ai["open"]>>;
  try {
    session = await open();
  } catch (error) {
    assert.ok(error instanceof AiError);
    assert.equal(error.code, code);
    return;
  }
  await session.close();
  assert.fail(`Expected open to reject with ${code}`);
}
void test("open rejects missing RunPrincipal fail-closed", async () => {
  await withAcp(
    () => Promise.resolve({ stopReason: "end_turn" }),
    {},
    async (ai) => {
      await assertOpenRejects(() => ai.open({ runId: "no-rp", goal: "g", tools: TOOLS }, sig()), "forbidden");
    },
  );
});
void test("open rejects RunPrincipal runId mismatch and expired principal", async () => {
  await withAcp(
    () => Promise.resolve({ stopReason: "end_turn" }),
    {},
    async (ai) => {
      await assertOpenRejects(
        () => ai.open({ runId: "mismatch", goal: "g", tools: TOOLS, principal: mkPrincipal("other") }, sig()),
        "forbidden",
      );
      await assertOpenRejects(
        () =>
          ai.open(
            {
              runId: "expired",
              goal: "g",
              tools: TOOLS,
              principal: mkPrincipal("expired", { expiresAt: new Date(Date.now() - 1).toISOString() }),
            },
            sig(),
          ),
        "access_revoked",
      );
    },
  );
});
void test("ACP session notify queues warning for turn boundary without concurrent prompt", async () => {
  const runId = "acp-notify";
  const received: string[] = [];
  const emittedMessages: string[] = [];
  let activePrompts = 0;
  let maxConcurrentPrompts = 0;
  let promptCalls = 0;
  await withAcp(
    async ({ promptText, notify }) => {
      promptCalls += 1;
      activePrompts += 1;
      maxConcurrentPrompts = Math.max(maxConcurrentPrompts, activePrompts);
      received.push(promptText);
      try {
        if (promptCalls === 1) {
          await notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "main-json" } });
        } else {
          await notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "notify-ack" } });
        }
        return { stopReason: "end_turn" };
      } finally {
        activePrompts -= 1;
      }
    },
    {},
    async (ai, mock) => {
      const session = await ai.open(
        { runId, goal: "fill", tools: TOOLS, principal: mkPrincipal(runId), executeTool: () => Promise.resolve({}) },
        sig(),
      );
      try {
        assert.equal(typeof session.notify, "function", "ACP session must expose notify");
        let sent = false;
        const res = await session.run(
          {
            onEvent: (ev) => {
              if (ev.kind === "message" && ev.text) {
                emittedMessages.push(ev.text);
                if (!sent) {
                  sent = true;
                  void session.notify!("context_warn_70: flush before 80%");
                }
              }
            },
          },
          sig(),
        );
        assert.equal(res.outcome, "completed");
        assert.equal(maxConcurrentPrompts, 1, "ACP must never run two concurrent session/prompt requests");
        assert.ok(
          mock.seenPrompts.some((p) => p.includes("context_warn_70")),
          "Mock ACP agent must receive context_warn_70 via session/prompt on turn boundary",
        );
        assert.equal(received.length, 2);
        assert.deepEqual(emittedMessages, ["main-json"], "Notify turn text must not contaminate main turn message");
      } finally {
        await session.close();
      }
    },
  );
});

void test("ACP hung boundary notify prompt aborts cleanly on deadline signal", async () => {
  const runId = "acp-notify-abort";
  const ac = new AbortController();
  let promptCalls = 0;
  let aborted = false;
  await withAcp(
    async ({ notify }) => {
      promptCalls += 1;
      if (promptCalls === 1) {
        await notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "main-ok" } });
        return { stopReason: "end_turn" };
      }
      // Simulate a provider that hangs on the warning prompt and ignores session/cancel.
      setTimeout(() => {
        aborted = true;
        ac.abort(new Error("deadline"));
      }, 40);
      return await new Promise<never>(() => {});
    },
    {},
    async (ai) => {
      const session = await ai.open(
        { runId, goal: "fill", tools: TOOLS, principal: mkPrincipal(runId), executeTool: () => Promise.resolve({}) },
        sig(),
      );
      try {
        let sent = false;
        const res = await session.run(
          {
            onEvent: (ev) => {
              if (ev.kind === "message" && !sent) {
                sent = true;
                void session.notify!("context_warn_70: flush before 80%");
              }
            },
          },
          ac.signal,
        );
        assert.equal(promptCalls, 2, "Mock agent must receive the boundary notify prompt");
        assert.equal(aborted, true, "Abort signal must interrupt the hung notify prompt");
        assert.equal(res.outcome, "cancelled");
      } finally {
        await session.close();
      }
    },
  );
});
