import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { buildAiWiring } from "../../apps/madarch/src/ai.ts";
import { AiError, aiFor, type Ai } from "../../packages/contracts/ai/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL, queryCount } from "./pg-helpers.ts";

const VERIFIED_BOUND = {
  kind: "verified-byte-bound" as const,
  enforcesMaxCompletionTokens: true as const,
  maxServerPrefixTokens: 64,
  perMessageOverhead: 16,
  perToolOverhead: 32,
  requestOverhead: 64,
};

async function startMockOpenAiServer() {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: `cmpl-${String(hits)}`,
        object: "chat.completion",
        created: 1,
        model: "qwen4",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseURL: `http://127.0.0.1:${String(addr.port)}/v1`,
    hits: () => hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

function makeHost(workspaceId: string) {
  const snap = {
    principal: { id: "alice" },
    workspaceId,
    revision: "1",
    permissions: ["ai.use"],
    opaque: undefined,
    signal: NO_ABORT(),
  };
  return { current: () => snap, subscribe: () => () => undefined, setWorkspace: () => undefined };
}

async function runWithAppAi(
  workspaceId: string,
  verified: { id: string; model: string; baseURL: string; bound: typeof VERIFIED_BOUND },
  env: NodeJS.ProcessEnv,
  fn: (ai: Ai) => Promise<void>,
): Promise<void> {
  const wiring = buildAiWiring(makeHost(workspaceId), PG_URL, env, [verified]);
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL, max: 2, applicationName: "madarch_ai_pg" }),
      ...wiring.plugins,
    ],
    grants: { ...PG_GRANTS, ...wiring.grants },
  });
  await kernel.start();
  try {
    await kernel.use(aiFor("fill.agent"), fn);
  } finally {
    await kernel.stop();
  }
}

async function runOneTurn(ai: Ai, requestId: string): Promise<void> {
  const s = await ai.open({ requestId, instructions: "hi", tools: [] }, NO_ABORT());
  try {
    const res = await s.turn({ kind: "text", text: "ping" }, NO_ABORT());
    assert.deepEqual(res.usage, { kind: "reported", totalTokens: 15, inputTokens: 10, outputTokens: 5 });
  } finally {
    await s.close();
  }
}

async function expectDisabled(ai: Ai, requestId: string): Promise<void> {
  await assert.rejects(
    () => ai.open({ requestId, instructions: "hi", tools: [] }, NO_ABORT()),
    (err: unknown) => err instanceof AiError && err.code === "ai_disabled",
  );
}

void test("PostgreSQL AI storage syncs MADARCH_AI_POLICIES authoritatively and disables removed policies", async () => {
  const srv = await startMockOpenAiServer();
  const wid = `ai_pg_${String(Date.now())}`;
  const verified = { id: "p-pg", baseURL: srv.baseURL, model: "qwen4", bound: VERIFIED_BOUND };
  const profiles = JSON.stringify([{ ...verified, allowNoKey: true }]);
  const enabled = JSON.stringify([
    { workspaceId: wid, enabled: true, profileId: "p-pg", driverId: "openai-compatible" },
  ]);
  const disabled = JSON.stringify([{ workspaceId: wid, enabled: false }]);
  const settledSql =
    "SELECT COUNT(*)::int AS cnt FROM ai_budget_reservations " +
    "WHERE workspace_id = $1 AND settled_tokens = 15 AND usage_kind = 'reported'";
  try {
    await runWithAppAi(wid, verified, { MADARCH_AI_PROFILES: profiles }, (ai) => expectDisabled(ai, "r0"));
    assert.equal(srv.hits(), 0);
    await runWithAppAi(wid, verified, { MADARCH_AI_PROFILES: profiles, MADARCH_AI_POLICIES: enabled }, (ai) =>
      runOneTurn(ai, "r1"),
    );
    assert.equal(srv.hits(), 1);
    assert.equal(await queryCount(settledSql, [wid]), 1);
    await runWithAppAi(wid, verified, { MADARCH_AI_PROFILES: profiles, MADARCH_AI_POLICIES: enabled }, (ai) =>
      runOneTurn(ai, "r2"),
    );
    assert.equal(srv.hits(), 2);
    assert.equal(await queryCount(settledSql, [wid]), 2);
    await runWithAppAi(wid, verified, { MADARCH_AI_PROFILES: profiles, MADARCH_AI_POLICIES: disabled }, (ai) =>
      expectDisabled(ai, "r3"),
    );
    await runWithAppAi(wid, verified, { MADARCH_AI_PROFILES: profiles, MADARCH_AI_POLICIES: enabled }, (ai) =>
      runOneTurn(ai, "r4"),
    );
    assert.equal(srv.hits(), 3);
    await runWithAppAi(wid, verified, { MADARCH_AI_PROFILES: profiles }, (ai) => expectDisabled(ai, "r5"));
    assert.equal(srv.hits(), 3);
  } finally {
    await srv.close();
  }
});
