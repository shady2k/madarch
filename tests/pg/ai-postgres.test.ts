import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAiWiring } from "../../apps/madarch/src/ai.ts";
import {
  AiError,
  aiFor,
  aiProvider,
  type Ai,
  type AiProvider,
  type AiUsageSample,
} from "../../packages/contracts/ai/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../../packages/plugin-api/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL, queryCount } from "./pg-helpers.ts";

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

const MOCK_SAMPLE: AiUsageSample = {
  scope: "run",
  sequence: 1,
  source: "acp",
  mode: "delta",
  totalTokens: 15,
  inputTokens: 10,
  outputTokens: 5,
};
async function runMockAcp(
  runId: string,
  obs: Parameters<Awaited<ReturnType<AiProvider["open"]>>["run"]>[0],
  hits: { n: number },
) {
  hits.n += 1;
  const ts = new Date().toISOString();
  await obs.onEvent({ runId, sequence: 1, kind: "usage", timestamp: ts, usage: MOCK_SAMPLE });
  await obs.onEvent({ runId, sequence: 2, kind: "message", timestamp: ts, text: "ok" });
  return {
    runId,
    outcome: "completed" as const,
    usage: { status: "complete" as const, totalTokens: 15, samples: [MOCK_SAMPLE] },
    finalSequence: 2,
  };
}
function mockAcpPlugin(hits: { n: number }): Plugin {
  const tok = aiProvider("acp");
  const provider: AiProvider = {
    driverId: "acp",
    open: (openIn) =>
      Promise.resolve({
        run: (obs) => runMockAcp(openIn.runId, obs, hits),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };
  return {
    manifest: { version: "0.1.0", id: "ai.acp", requires: [], provides: [tok] },
    setup: (ctx) => {
      ctx.provide(tok, provider);
    },
  };
}

async function runWithAppAi(
  workspaceId: string,
  env: NodeJS.ProcessEnv,
  hits: { n: number },
  fn: (ai: Ai) => Promise<void>,
) {
  const wiring = buildAiWiring(makeHost(workspaceId), PG_URL, env);
  const plugins = wiring.plugins.map((p) => (p.manifest.id === "ai.acp" ? mockAcpPlugin(hits) : p));
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max: 2, applicationName: "madarch_ai_pg" }), ...plugins],
    grants: { ...PG_GRANTS, ...wiring.grants },
  });
  await kernel.start();
  try {
    await kernel.use(aiFor("fill.agent"), fn);
  } finally {
    await kernel.stop();
  }
}

async function runOneSession(ai: Ai, runId: string, workspaceId: string): Promise<void> {
  const principal = {
    runId,
    workspaceId,
    automationId: "pg-rule",
    principalId: "alice",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: [],
    writeOperations: [],
  };
  const s = await ai.open({ runId, goal: "hi", tools: [], principal, budget: { maxTokens: 10 } }, NO_ABORT());
  try {
    const res = await s.run({ onEvent: () => undefined }, NO_ABORT());
    assert.equal(res.outcome, "cancelled");
    assert.equal(res.reason, "token_budget_exceeded");
    assert.equal(res.usage.totalTokens, 15);
    assert.equal(res.usage.overshoot, 5);
    await assert.rejects(
      () => s.run({ onEvent: () => undefined }, NO_ABORT()),
      (e: unknown) => e instanceof AiError && e.code === "session_busy",
    );
  } finally {
    await s.close();
  }
}

async function expectDisabled(ai: Ai, runId: string): Promise<void> {
  await assert.rejects(
    () => ai.open({ runId, goal: "hi", tools: [] }, NO_ABORT()),
    (e: unknown) => e instanceof AiError && e.code === "ai_disabled",
  );
}

void test("PostgreSQL AI storage syncs MADARCH_AI_POLICIES authoritatively for ACP driver", async () => {
  const [hits, wid] = [{ n: 0 }, `ai_pg_${String(Date.now())}`];
  const profiles = JSON.stringify([{ id: "p-pg", command: "mock-acp" }]);
  const enabled = JSON.stringify([{ workspaceId: wid, enabled: true, profileId: "p-pg", driverId: "acp" }]);
  const disabled = JSON.stringify([{ workspaceId: wid, enabled: false }]);
  const sql =
    "SELECT COUNT(*)::int AS cnt FROM ai_budget_reservations WHERE workspace_id = $1 AND reserved_tokens = 10 AND settled_tokens = 15 AND usage_kind = 'reported'";
  await runWithAppAi(wid, { MADARCH_AI_PROFILES: profiles }, hits, (ai) => expectDisabled(ai, "r0"));
  assert.equal(hits.n, 0);
  await runWithAppAi(wid, { MADARCH_AI_PROFILES: profiles, MADARCH_AI_POLICIES: enabled }, hits, (ai) =>
    runOneSession(ai, "r1", wid),
  );
  assert.equal(hits.n, 1);
  assert.equal(await queryCount(sql, [wid]), 1);
  await runWithAppAi(wid, { MADARCH_AI_PROFILES: profiles, MADARCH_AI_POLICIES: disabled }, hits, (ai) =>
    expectDisabled(ai, "r2"),
  );
  await runWithAppAi(wid, { MADARCH_AI_PROFILES: profiles }, hits, (ai) => expectDisabled(ai, "r3"));
  assert.equal(hits.n, 1);
});
