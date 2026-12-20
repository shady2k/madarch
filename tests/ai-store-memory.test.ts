import assert from "node:assert/strict";
import { test } from "node:test";
import { aiStore, type AiStore } from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";

const sig = () => new AbortController().signal;

async function assertIndexedStore(store: AiStore): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    const ws = `ws-${String(i % 10)}`;
    await store.reserve(
      {
        workspaceId: ws,
        consumerId: "c",
        requestId: `o-${String(i)}`,
        reservationId: `r-${String(i)}`,
        tokens: 50,
        limitTokens: 100,
      },
      sig(),
    );
  }
  const r1 = await store.reserve(
    { workspaceId: "ws-1", consumerId: "c", requestId: "target", reservationId: "t-1", tokens: 40, limitTokens: 100 },
    sig(),
  );
  assert.deepEqual(r1, { outcome: "reserved", remainingTokens: 60 });
  await store.settle(
    { workspaceId: "ws-1", reservationId: "t-1", usage: { kind: "reported", totalTokens: 12 } },
    sig(),
  );
  const probe = await store.reserve(
    { workspaceId: "ws-1", consumerId: "p", requestId: "target", reservationId: "p-1", tokens: 0, limitTokens: 100 },
    sig(),
  );
  assert.equal(probe.remainingTokens, 88);
}

void test("in-memory AI store indexes reservations by (workspaceId, requestId)", async () => {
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
