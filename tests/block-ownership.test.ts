import { expect, test } from "bun:test";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityBlock, entityBlock } from "../plugins/entity/block/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (c: OperationContext) => ({
  graphId: c.workspaceId,
  revision: c.revision,
  subject: c.principal.id,
});
const ALL_PERMS = [
  "milestone.read",
  "milestone.write",
  "block.read",
  "block.write",
  "statement.read",
  "statement.write",
];

async function startFixture(perms: readonly string[] = ALL_PERMS) {
  const defs = [
    ["milestone", entityMilestone, createEntityMilestone],
    ["block", entityBlock, createEntityBlock],
    ["statement", entityStatement, createEntityStatement],
  ] as const;
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const host = createTestHost("owner", "ws-1", [...perms]);
  const revoke = (perm: string) => {
    host.set(
      "owner",
      "ws-1",
      host.current().permissions.filter((p) => p !== perm),
    );
  };
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      ...defs.map(([, , create]) => create({ resolveScope })),
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage.name] },
      "system.graph": { read: [graphStorage.name], provide: [graph.name] },
      operations: { read: providers.map(({ token }) => token.name), provide: [operations.name] },
      "system.entity.milestone": { read: [graph.name], provide: [entityMilestone.name] },
      "system.entity.block": { read: [graph.name], provide: [entityBlock.name] },
      "system.entity.statement": { read: [graph.name], provide: [entityStatement.name] },
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  const desc = (name: string) => kernel.use(operations, (api) => api.describe(name));
  return { kernel, call, desc, revoke };
}

async function seedOrderedBlocks(call: <T>(name: string, input: unknown) => Promise<T>) {
  const ms = await call<{ value: { entity: { id: string } } }>("milestone.create", {
    requestId: "req-ms",
    identifier: "M1",
    name: "Milestone 1",
  });
  const b1 = await call<{ value: { entity: { id: string } } }>("block.create", {
    requestId: "req-b1",
    name: "b1",
    title: "Alpha",
  });
  const b2 = await call<{ value: { entity: { id: string } } }>("block.create", {
    requestId: "req-b2",
    name: "b2",
    title: "Beta",
  });
  const link1 = await call<{ outcome: string }>("block.relation.link", {
    requestId: "req-l1",
    relationType: "has-block",
    fromId: ms.value.entity.id,
    toId: b1.value.entity.id,
    placement: { at: "last" },
  });
  const link2 = await call<{ outcome: string }>("block.relation.link", {
    requestId: "req-l2",
    relationType: "has-block",
    fromId: ms.value.entity.id,
    toId: b2.value.entity.id,
    placement: { at: "first" },
  });
  return { msId: ms.value.entity.id, outcomes: [link1.outcome, link2.outcome] };
}

test("block dynamic ownership publishes acceptsBlocks, links ordered blocks without BLOCK_OWNERS, and lists in order", async () => {
  const { kernel, call, desc } = await startFixture();
  try {
    const msSchema = await call<Record<string, unknown>>("milestone.schema", {});
    const pres = msSchema.presentation as Record<string, unknown> | undefined;
    expect(pres?.acceptsBlocks).toBe(true);
    expect((await desc("block.list-by-owner"))?.objectRole).toBe("blocks");

    const { msId, outcomes } = await seedOrderedBlocks(call);
    expect(outcomes).toEqual(["committed", "committed"]);

    const listed = await call<{ items: { id: string; value: string }[]; blocks: { id: string; title: string }[] }>(
      "block.list-by-owner",
      { owner: { entityKind: "milestone", id: msId } },
    );
    expect(listed.blocks.map((b) => b.title)).toEqual(["Beta", "Alpha"]);
    expect(listed.items.map((i) => i.value)).toEqual(["Beta", "Alpha"]);
  } finally {
    await kernel.stop();
  }
});

async function expectRejects(p: Promise<unknown>, pattern?: RegExp): Promise<void> {
  try {
    await p;
  } catch (err) {
    if (pattern) expect(err instanceof Error ? err.message : String(err)).toMatch(pattern);
    return;
  }
  throw new Error("Expected promise to reject");
}

test("block.list-by-owner rejects when owner read access is denied", async () => {
  const { kernel, call } = await startFixture(["block.read"]);
  try {
    await expectRejects(call("block.list-by-owner", { owner: { entityKind: "milestone", id: "ms-1" } }));
  } finally {
    await kernel.stop();
  }
});

test("block.list-by-owner distinguishes missing owner from empty owner", async () => {
  const { kernel, call } = await startFixture();
  try {
    await expectRejects(call("block.list-by-owner", { owner: { entityKind: "milestone", id: "missing-id" } }));
    const emptyMs = await call<{ value: { entity: { id: string } } }>("milestone.create", {
      requestId: "req-empty-ms",
      identifier: "M-EMPTY",
      name: "Empty Milestone",
    });
    const res = await call<{ items: unknown[]; blocks: unknown[] }>("block.list-by-owner", {
      owner: { entityKind: "milestone", id: emptyMs.value.entity.id },
    });
    expect(res).toEqual({ items: [], blocks: [] });
    await expectRejects(
      call("block.list-by-owner", {
        owner: { entityKind: "milestone", id: emptyMs.value.entity.id, unexpected: true },
      }),
      /Invalid input/,
    );
  } finally {
    await kernel.stop();
  }
});

const stmtPayload = (requestId: string, name: string, text: string) => ({
  requestId,
  page: "p1",
  name,
  section: null,
  order: 1,
  text,
  language: "en",
  author: "owner",
  authorKind: "person",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
  staleReason: null,
});

async function linkFirstBlockStatement(
  call: <T>(name: string, input: unknown) => Promise<T>,
  reqPrefix: string,
  text: string,
) {
  const seeded = await seedOrderedBlocks(call);
  const listed = await call<{ blocks: { id: string }[] }>("block.list-by-owner", {
    owner: { entityKind: "milestone", id: seeded.msId },
  });
  const firstBlock = listed.blocks[0];
  if (!firstBlock) throw new Error("Expected seeded block");
  const st = await call<{ value: { entity: { id: string } } }>(
    "statement.create",
    stmtPayload(`${reqPrefix}-st`, `${reqPrefix}-name`, text),
  );
  const linkRes = await call<{ outcome: string }>("block.relation.link", {
    requestId: `${reqPrefix}-bs`,
    relationType: "has-statement",
    fromId: firstBlock.id,
    toId: st.value.entity.id,
    placement: { at: "last" },
  });
  expect(linkRes.outcome).toBe("committed");
  return seeded.msId;
}

test("block.list-by-owner reads target statements amid unrelated noise", async () => {
  const { kernel, call } = await startFixture();
  try {
    const msId = await linkFirstBlockStatement(call, "noise", "Secret statement text");
    await call("statement.create", stmtPayload("req-st-noise", "noise-stmt", "Unrelated statement"));
    await call("block.create", { requestId: "req-b-noise", name: "noise", title: "Unrelated block" });
    const full = await call<{ items: { value: string }[] }>("block.list-by-owner", {
      owner: { entityKind: "milestone", id: msId },
    });
    expect(full.items.map((i) => i.value)).toEqual(["Secret statement text", "Alpha"]);
  } finally {
    await kernel.stop();
  }
});

test("block.list-by-owner rejects when statement.read is denied", async () => {
  const { kernel, call, revoke } = await startFixture();
  try {
    const msId = await linkFirstBlockStatement(call, "deny", "Protected statement");
    const before = await call<{ items: { value: string }[] }>("block.list-by-owner", {
      owner: { entityKind: "milestone", id: msId },
    });
    expect(before.items.map((i) => i.value)).toEqual(["Protected statement", "Alpha"]);
    revoke("statement.read");
    await expectRejects(call("block.list-by-owner", { owner: { entityKind: "milestone", id: msId } }));
  } finally {
    await kernel.stop();
  }
});
