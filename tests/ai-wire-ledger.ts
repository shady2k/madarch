import assert from "node:assert/strict";
import { aiStore } from "../packages/contracts/ai/src/index.ts";
import type { createKernel } from "../packages/kernel/src/bootstrap.ts";
export async function assertLedger(
  k: ReturnType<typeof createKernel>,
  mode: string,
  workspaceId: string,
  limitTokens: number,
  cost: number,
) {
  const receipt = await k.use(aiStore, (store) =>
    store.reserve(
      { workspaceId, consumerId: "probe", requestId: `${mode}:agent`, reservationId: "probe", tokens: 0, limitTokens },
      new AbortController().signal,
    ),
  );
  assert.equal(receipt.remainingTokens, mode === "unknown" ? 0 : Math.max(0, limitTokens - cost));
}
