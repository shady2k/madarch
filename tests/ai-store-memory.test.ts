import assert from "node:assert/strict";
import { test } from "node:test";
import { aiStore, type AiStore, type AiUsage } from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";

const sig = () => new AbortController().signal;

const resReq = (requestId: string, reservationId: string, tokens: number, workspaceId = "ws-1", consumerId = "c") => ({
  workspaceId,
  consumerId,
  requestId,
  reservationId,
  tokens,
  limitTokens: 100,
});
async function checkUsage(store: AiStore, req: string, rid: string, usage: AiUsage, expected: number) {
  const r = await store.reserve(resReq(req, rid, 40), sig());
  assert.equal(r.remainingTokens, 60);
  await store.settle({ workspaceId: "ws-1", reservationId: rid, usage }, sig());
  assert.equal((await store.reserve(resReq(req, `p-${rid}`, 0, "ws-1", "p"), sig())).remainingTokens, expected);
}
async function assertIndexedStore(store: AiStore): Promise<void> {
  for (let i = 0; i < 500; i++) {
    await store.reserve(resReq(`o-${String(i)}`, `r-${String(i)}`, 50, `ws-${String(i % 10)}`), sig());
  }
  await checkUsage(store, "target", "t-1", { status: "complete", totalTokens: 12 }, 88);
  await checkUsage(store, "partial-req", "tp-1", { status: "partial", totalTokens: 55 }, 45);
  await checkUsage(store, "unk-req", "tu-1", { status: "unknown", totalTokens: null }, 60);
}

void test("in-memory AI store indexes reservations and handles complete/partial/unknown usage", async () => {
  const k = createKernel({
    plugins: [createMemoryAiStorage()],
    grants: { "ai-storage-memory": { read: [], provide: [aiStore.name] } },
  });
  await k.start();
  try {
    await k.use(aiStore, assertIndexedStore);
  } finally {
    await k.stop();
  }
});
