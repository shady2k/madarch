import { applyEvidence } from "../../test-support/evidence-test-operations.ts";
import { eventsListOperation } from "../../packages/contracts/graph/src/operations.ts";
import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
import { withRoot } from "../ai-acp-accept-fx.ts";
import { prodKernel } from "./operation-receipts-fx.ts";

async function assertReceipt(ops: Operations) {
  const journal = await eventsListOperation.call(ops, { topic: "operation.receipt", technical: true });
  const payload = journal.items
    .map((item) => graphRow.safeParse(item.payload).data)
    .find((item) => item?.operation === applyEvidence.name);
  assert.deepEqual(payload?.response, {
    kind: "validation",
    code: "outside_batch",
    issues: [
      {
        path: "writes[0]",
        code: "outside_batch",
        message: "This operation is unavailable in the batch.",
        fix: "Use a supported write operation.",
      },
    ],
  });
}

void test("the evidence batch receipt records a safe rollback issue", { timeout: 20000 }, () =>
  withRoot(async () => {
    const workspace = crypto.randomUUID();
    const { k, host } = prodKernel(workspace, () => "", false, [
      "events.audit.read",
      "workspace.owner",
      "workspace.write",
      "graph.apply",
    ]);
    await k.start();
    try {
      await k.use(operations, async (ops) => {
        const client = ops.forClient?.({
          grantId: "cli",
          via: "cli",
          principalId: host.current().principal.id,
          workspaceId: workspace,
          revision: host.current().revision,
          actions: ["read", "create", "update"],
          types: ["*"],
          live: () => true,
        });
        assert.ok(client);
        assert.deepEqual(
          await applyEvidence.call(client, {
            writes: [{ operation: "unavailable.upsert", input: { name: "private-input" } }],
          }),
          { outcome: "rolled_back", failure: { index: 0, operation: "unavailable.upsert", code: "outside_batch" } },
        );
        await assertReceipt(ops);
      });
    } finally {
      await k.stop();
    }
  }),
);
