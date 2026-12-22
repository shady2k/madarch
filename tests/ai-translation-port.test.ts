import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAiWiring } from "../apps/madarch/src/ai.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import { aiFor } from "../packages/contracts/ai/src/index.ts";
import type { RunPrincipal } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createAcpProvider } from "../plugins/ai/acp/src/index.ts";
import { createAiTranslationPort } from "../plugins/platform/translation/src/ai-port.ts";
import { createMockAcpSpawner } from "./ai-acp-fixture.ts";

const WS = "ai-tr-ws";
const req = {
  sourceLang: "en",
  targetLang: "ru",
  items: { k: "Hi" },
  glossary: [],
  protectedTokens: [],
  context: "ui" as const,
};
const rp: RunPrincipal = {
  runId: "tr-run-7",
  workspaceId: WS,
  automationId: "rule-tr",
  principalId: "tr-actor",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  allowedOperations: [],
  writeOperations: [],
};
const makeTrKernel = (onPrompt: (p: string) => void) => {
  const host = readHost({
    MADARCH_HOST_ACCESS: JSON.stringify({
      workspaceId: WS,
      principal: { id: "tr-actor" },
      revision: "1",
      permissions: ["ai.use"],
    }),
  });
  const profile = { id: "p-acp", command: "mock-acp", graceMs: 40, termMs: 40, killMs: 40 };
  const ai = buildAiWiring(host, undefined, {
    MADARCH_AI_PROFILES: JSON.stringify([profile]),
    MADARCH_AI_POLICIES: JSON.stringify([{ workspaceId: WS, enabled: true, profileId: "p-acp", driverId: "acp" }]),
  });
  const mock = createMockAcpSpawner(async ({ promptText, notify }) => {
    onPrompt(promptText);
    await notify({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: JSON.stringify({ translations: { k: "Привет" } }) },
    });
    await notify({
      sessionUpdate: "usage_update",
      used: 4,
      size: 100,
      _meta: { madarchUsage: { scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 4 } },
    });
    return { stopReason: "end_turn" };
  });
  const k = createKernel({
    plugins: ai.plugins.map((p) =>
      p.manifest.id === "ai.acp" ? createAcpProvider({ profiles: [profile], spawn: mock.spawn }) : p,
    ),
    grants: ai.grants,
  });
  return { k, mock };
};
void test("production AI translation port is fail-closed without RunPrincipal and attributes run via mock ACP", async () => {
  let seenPrompt = "";
  const { k, mock } = makeTrKernel((p) => {
    seenPrompt = p;
  });
  await k.start();
  try {
    await k.use(aiFor("translation"), async (svc) => {
      const disabled = createAiTranslationPort(svc);
      assert.equal(disabled.isEnabled(), false);
      await assert.rejects(() => disabled.translate(req));
      assert.equal(mock.children.length, 0);
      const out = await createAiTranslationPort(svc, () => rp).translate(req);
      assert.deepEqual(out.translations, { k: "Привет" });
      assert.deepEqual([seenPrompt.includes("tr-run-7"), seenPrompt.includes("rule-tr")], [false, false]);
    });
  } finally {
    await k.stop();
  }
});
