import assert from "node:assert/strict";
import { test } from "node:test";
import type { AiRunEvent } from "../packages/contracts/ai/src/index.ts";
import { McpOverAcpCaller } from "../plugins/ai/acp/node_modules/@agentclientprotocol/sdk/dist/v1/unstable/acp.js";
import type { MockAgentBehavior } from "./ai-acp-fixture.ts";
import { defer, mkPrincipal, sig, TOOLS, withAcp } from "./ai-acp-helpers.ts";

const authBehavior: MockAgentBehavior = async ({ client, mcpServerId, sessionId, notify }) => {
  const caller = new McpOverAcpCaller({ clientInfo: { name: "a", version: "1" } });
  const badSid = await caller
    .request(
      client,
      mcpServerId,
      "tools/call",
      { name: "graph.read", arguments: { id: "1" } },
      { sessionId: "wrong-session" },
    )
    .catch((e: unknown) => ({ error: e }));
  assert.ok("error" in badSid);
  const badTool = await caller
    .request(client, mcpServerId, "tools/call", { name: "evil.exec", arguments: {} }, { sessionId })
    .catch((e: unknown) => ({ error: e }));
  assert.ok("error" in badTool);
  const badArg = await caller.request(
    client,
    mcpServerId,
    "tools/call",
    { name: "graph.read", arguments: {} },
    { sessionId },
  );
  assert.match(JSON.stringify(badArg), /isError|Missing|invalid/i);
  const okWrite = await caller.request(
    client,
    mcpServerId,
    "tools/call",
    { name: "entity.write", arguments: { name: "Svc", apiKey: "secret-val" } },
    { sessionId },
  );
  assert.match(JSON.stringify(okWrite), /ok/);
  await notify({
    sessionUpdate: "usage_update",
    used: 10,
    size: 1000,
    _meta: { madarchUsage: { scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 12 } },
  });
  return { stopReason: "end_turn" };
};
void test("scoped MCP gateway enforces per-call authorization, arg validation, and audit receipts", async () => {
  const executed: string[] = [];
  await withAcp(authBehavior, {}, async (ai) => {
    const events: AiRunEvent[] = [];
    const s = await ai.open(
      {
        runId: "auth-1",
        goal: "g",
        tools: TOOLS,
        principal: mkPrincipal("auth-1"),
        executeTool: (c) => {
          executed.push(c.tool);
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
    assert.equal(res.outcome, "completed");
    assert.deepEqual(executed, ["entity.write"]);
    const receipt = events.find((e) => e.receipt)?.receipt;
    assert.deepEqual([receipt?.runId, receipt?.actorId, receipt?.tool], ["auth-1", "alice", "entity.write"]);
    assert.equal((receipt?.args as Record<string, unknown>).apiKey, "[REDACTED]");
    assert.match(receipt?.resultDigest ?? "", /^[a-f0-9]{64}$/);
    await s.close();
  });
});
const revokeBehavior =
  (revoked: Promise<undefined>, held: ReturnType<typeof defer>, results: string[]): MockAgentBehavior =>
  async ({ client, mcpServerId, sessionId }) => {
    const caller = new McpOverAcpCaller({ clientInfo: { name: "a", version: "1" } });
    const call = (id: string) =>
      caller.request(client, mcpServerId, "tools/call", { name: "graph.read", arguments: { id } }, { sessionId }).then(
        (v) => JSON.stringify(v),
        (e: unknown) => `err:${e instanceof Error ? e.message : String(e)}`,
      );
    const firstP = call("1");
    await revoked;
    results.push(await call("2"));
    held.resolve();
    results.push(await firstP);
    results.push(await call("3"));
    return { stopReason: "end_turn" };
  };
void test("in-flight, queued, and post-revoke tool calls fail closed after grant revocation", async () => {
  const [entered, revoked, held] = [defer(), defer(), defer()];
  const results: string[] = [];
  let calls = 0;
  await withAcp(revokeBehavior(revoked.promise, held, results), {}, async (ai) => {
    const s = await ai.open(
      {
        runId: "rev-1",
        goal: "g",
        tools: TOOLS,
        principal: mkPrincipal("rev-1"),
        executeTool: async () => {
          calls++;
          if (calls === 1) {
            entered.resolve();
            await held.promise;
          }
          return { ok: true };
        },
      },
      sig(),
    );
    const runP = s.run({ onEvent: () => undefined }, sig());
    await entered.promise;
    const cancelP = s.cancel("revoke-now");
    revoked.resolve();
    await cancelP;
    assert.equal((await runP).outcome, "cancelled");
    assert.equal(calls, 1);
    for (const r of results) assert.match(r, /revoked|isError|err:|disposed|closed/i);
    await s.close();
  });
});
