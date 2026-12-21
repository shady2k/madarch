import assert from "node:assert/strict";
import { test } from "node:test";
import type { AiRunEvent } from "../packages/contracts/ai/src/index.ts";
import { mkPrincipal, sig, TOOLS, withAcp } from "./ai-acp-helpers.ts";

const waitCancel = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true },
    );
    setTimeout(resolve, 150);
  });
void test("cancellation revokes grant, reaps child, and repeated cancel is idempotent", async () => {
  await withAcp(
    async ({ notify, signal }) => {
      await notify({
        sessionUpdate: "usage_update",
        used: 5,
        size: 100,
        _meta: { madarchUsage: { scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 8 } },
      });
      await waitCancel(signal);
      return { stopReason: "cancelled" };
    },
    {},
    async (ai, mock) => {
      const events: AiRunEvent[] = [];
      const s = await ai.open(
        {
          runId: "c-1",
          goal: "g",
          tools: TOOLS,
          principal: mkPrincipal("c-1"),
          executeTool: () => Promise.resolve({ ok: true }),
        },
        sig(),
      );
      const runP = s.run({ onEvent: (e) => void events.push(e) }, sig());
      await new Promise((r) => setTimeout(r, 40));
      await Promise.all([s.cancel("stop"), s.cancel("stop-2")]);
      const res = await runP;
      assert.equal(res.outcome, "cancelled");
      assert.equal(res.usage.totalTokens, 8);
      assert.equal(mock.children[0]?.exited(), true);
      assert.equal(events.filter((e) => e.kind === "cancelled").length, 1);
      await s.close();
    },
  );
});

void test("unreapable child returns failed with cleanup_failed and never reports zero usage", async () => {
  await withAcp(
    async () => new Promise(() => undefined),
    { unreapable: true },
    async (ai, mock) => {
      const s = await ai.open({ runId: "unreap-1", goal: "g", tools: [], principal: mkPrincipal("unreap-1") }, sig());
      const runP = s.run({ onEvent: () => undefined }, sig());
      await new Promise((r) => setTimeout(r, 30));
      await s.cancel("stop");
      const res = await runP;
      assert.deepEqual(
        [res.outcome, res.reason, res.usage.status, res.usage.totalTokens],
        ["failed", "cleanup_failed", "unknown", null],
      );
      assert.ok(mock.children[0]?.signals.includes("SIGTERM"));
      assert.ok(mock.children[0]?.signals.includes("SIGKILL"));
    },
  );
});

void test("malformed ACP update fails deterministically with protocol_error", async () => {
  await withAcp(
    async ({ notify }) => {
      await notify({
        sessionUpdate: "agent_message_chunk",
        content: { type: "image", data: "AA==", mimeType: "image/png" },
      });
      await new Promise((r) => setTimeout(r, 100));
      return { stopReason: "end_turn" };
    },
    {},
    async (ai) => {
      const s = await ai.open({ runId: "mal-1", goal: "g", tools: [], principal: mkPrincipal("mal-1") }, sig());
      const res = await s.run({ onEvent: () => undefined }, sig());
      assert.deepEqual([res.outcome, res.reason], ["failed", "protocol_error"]);
      await s.close();
    },
  );
});

void test("denied fs/permission requests fail closed without hanging", async () => {
  await withAcp(
    async ({ client, sessionId }) => {
      const perm = await client.request(
        "session/request_permission" as never,
        { sessionId, toolCall: { toolCallId: "x" }, options: [] } as never,
      );
      assert.deepEqual(perm, { outcome: { outcome: "cancelled" } });
      await assert.rejects(() =>
        client.request("fs/read_text_file" as never, { sessionId, path: "/etc/passwd" } as never),
      );
      return { stopReason: "end_turn" };
    },
    {},
    async (ai) => {
      const s = await ai.open({ runId: "perm-1", goal: "g", tools: [], principal: mkPrincipal("perm-1") }, sig());
      const res = await s.run({ onEvent: () => undefined }, sig());
      assert.deepEqual([res.outcome, res.usage.status, res.usage.totalTokens], ["completed", "unknown", null]);
      await s.close();
    },
  );
});

void test("observer failure and backpressure abort run and reap child without hanging", async () => {
  await withAcp(
    async ({ notify }) => {
      for (let i = 0; i < 4; i++)
        await notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `m${String(i)}` } });
      await new Promise((r) => setTimeout(r, 200));
      return { stopReason: "end_turn" };
    },
    { maxQueue: 1, timeoutMs: 30 },
    async (ai, mock) => {
      const s = await ai.open({ runId: "obs-1", goal: "g", tools: [], principal: mkPrincipal("obs-1") }, sig());
      const res = await s.run({ onEvent: () => new Promise(() => undefined) }, sig());
      assert.deepEqual([res.outcome, res.reason], ["failed", "observer_error"]);
      assert.equal(mock.children[0]?.exited(), true);
      await s.close();
    },
  );
});
