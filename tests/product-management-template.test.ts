import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { buildEntityWiring } from "../apps/madarch/src/entities.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import type { OperationReceipt } from "../packages/contracts/operation-receipt/src/index.ts";
import {
  operations,
  PublicOperationError,
  type OperationContext,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const ALL_PREFIXES = [
  "statement",
  "task",
  "requirement",
  "use-case",
  "milestone",
  "idea",
  "research",
  "adr",
  "open-question",
  "rule",
  "rule-check",
  "diagram",
  "component",
  "glossary-term",
  "account",
  "person",
  "environment",
  "deployment",
  "host",
  "software-system",
  "crosscutting-concept",
  "domain",
  "bounded-context",
  "contract",
  "api-operation",
  "state-machine",
  "state",
  "transition",
  "state-event",
  "runtime-scenario",
  "scenario-step",
  "external-system",
  "technology",
  "acceptance-criterion",
  "commit",
  "test-case",
  "test-result",
  "defect",
  "release",
  "ci-workflow",
  "ci-job",
  "incident",
  "known-issue",
] as const;
const scopeOf = (ctx: Pick<OperationContext, "workspaceId" | "principal" | "revision">) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});
const hostOf = (permissions: readonly string[]) => ({
  current: () => ({
    principal: { id: "pm-owner" },
    workspaceId: "pm-space-1",
    revision: "1",
    permissions,
    opaque: undefined,
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
});
export function createProductManagementRuntime(
  storage: ReturnType<typeof createMemoryGraphStorage>,
  permissions: readonly string[],
  now = () => "2026-12-20T00:00:00.000Z",
  onReceipt?: (receipt: OperationReceipt) => void,
) {
  const wiring = buildEntityWiring(scopeOf, "product-management", undefined, now);
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      storage,
      createGraph(),
      ...wiring.plugins,
      createOperations({
        host: hostOf(permissions),
        providers: wiring.providers,
        validator: createContractValidator(),
        ...(onReceipt && { onReceipt: { append: onReceipt } }),
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...wiring.grants,
      operations: { read: wiring.opReads, provide: [operations] },
    },
  });
  const call = <T>(name: string, input: unknown = {}) =>
    kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<T>;
  const list = () => kernel.use(operations, (ops: Operations) => ops.list());
  const describeAll = () =>
    kernel.use(operations, (ops: Operations) =>
      ops
        .list()
        .map((n) => ops.describe(n))
        .filter((d) => d !== undefined),
    );
  return { kernel, call, list, describeAll };
}
void test("product-management template creates clean workspace with all 43 product entities and excludes retired types", async () => {
  const rt = createProductManagementRuntime(createMemoryGraphStorage(), readHost({}, true).current().permissions);
  await rt.kernel.start();
  try {
    const state = await rt.call<{ preset: { views: unknown } }>("template.state");
    assert.deepEqual(state.preset.views, PRODUCT_MANAGEMENT_PRESET.views);
    const preset = await rt.call<{ id: string; title: string; sections: Array<{ id: string }> }>("template.describe");
    assert.deepEqual([preset.id, preset.title], ["product-management", "Product management"]);
    assert.deepEqual(
      preset.sections.map(({ id }) => id),
      [...ALL_PREFIXES],
    );
    for (const kind of ["document", "architecture-description"]) {
      assert.ok(!PRODUCT_MANAGEMENT_PRESET.permissions.includes(`${kind}.read`));
      await assert.rejects(() => rt.call(`${kind}.list`), /Operation not found/);
    }
    const applied = await rt.call<{ outcome: string; applied: boolean }>("template.apply", { requestId: "apply-1" });
    assert.deepEqual([applied.outcome, applied.applied], ["committed", true]);
    for (const prefix of ALL_PREFIXES) {
      assert.deepEqual((await rt.call<{ items: unknown[] }>(`${prefix}.list`, {})).items, []);
      assert.ok((await rt.list()).includes(`${prefix}.create`));
    }
  } finally {
    await rt.kernel.stop();
  }
});
function pairingTypes(ops: Operations): readonly string[] {
  return [
    ...new Set(
      (ops.describeAll?.() ?? []).flatMap((descriptor) =>
        descriptor.registeredEntityKind ? [descriptor.registeredEntityKind] : [],
      ),
    ),
  ];
}
function legacyPairingTypes(ops: Operations): readonly string[] {
  return [
    ...new Set(
      (ops.describeAll?.() ?? []).flatMap((descriptor) => {
        const prefix = descriptor.name.slice(0, descriptor.name.indexOf("."));
        return descriptor.registeredEntityKind && prefix ? [prefix] : [];
      }),
    ),
  ];
}
function pairedClient(ops: Operations, types: readonly string[]): Operations {
  const client = ops.forClient?.({
    principalId: "pm-owner",
    grantId: "grant-1",
    workspaceId: "pm-space-1",
    revision: "1",
    actions: ["read", "create"],
    types,
    live: () => true,
  });
  if (!client) throw new Error("missing forClient");
  return client;
}
function keyEdgeOwners(ops: Operations): readonly string[] {
  const descriptors = ops.describeAll?.() ?? [];
  return [...new Set(descriptors.flatMap(({ collection }) => collection?.requiredOwner ?? []))];
}
async function verifyPairedKeyEdgeFlow(ops: Operations) {
  const types = pairingTypes(ops);
  assert.ok(types.includes("doc.use-case") && types.includes("c4.software-system"));
  assert.ok(!types.includes("use-case") && !types.includes("software-system"));
  const client = pairedClient(ops, types);
  const legacy = pairedClient(ops, legacyPairingTypes(ops));
  assert.deepEqual([...legacy.list()].sort(), [...client.list()].sort());
  for (const name of ["glossary-term.list", "api-operation.list", "data-query.list", "state-event.list"]) {
    assert.ok(client.list().includes(name), `missing namespaced entity operation ${name}`);
  }
  const owners = keyEdgeOwners(ops);
  assert.ok(owners.includes("software-system"));
  for (const target of owners)
    assert.ok(client.list().includes(`${target}.list`), `missing keyEdge owner operation ${target}.list`);
  for (const [index, paired] of [client, legacy].entries()) {
    const system = (await paired.invoke("software-system.create", {
      requestId: `system-${String(index)}`,
      name: `Booking ${String(index)}`,
    })) as { outcome: string; value: { entity: { id: string } } };
    assert.equal(system.outcome, "committed");
    const useCase = (await paired.invoke("use-case.create", {
      requestId: `usecase-${String(index)}`,
      identifier: `UC-${String(index)}`,
      name: "Book a flight",
      goal: "Reserve a seat",
      participants: JSON.stringify([{ id: "traveller", label: "Traveller", targetRef: system.value.entity.id }]),
      ownerId: system.value.entity.id,
    })) as { outcome: string; value: { entity: { id: string } } };
    assert.equal(useCase.outcome, "committed");
  }
}
void test("paired client gets every active entity type and required keyEdge owner operations", async () => {
  const rt = createProductManagementRuntime(createMemoryGraphStorage(), readHost({}, true).current().permissions);
  await rt.kernel.start();
  try {
    await rt.kernel.use(operations, verifyPairedKeyEdgeFlow);
  } finally {
    await rt.kernel.stop();
  }
});

void test("use-case.create without ownerId returns owner_id_required and keeps safe receipt arguments", async () => {
  const receipts: OperationReceipt[] = [];
  const rt = createProductManagementRuntime(
    createMemoryGraphStorage(),
    readHost({}, true).current().permissions,
    () => "2026-12-20T00:00:00.000Z",
    (receipt) => void receipts.push(receipt),
  );
  await rt.kernel.start();
  try {
    const input = {
      requestId: "missing-owner",
      identifier: "UC-1",
      name: "Book a flight",
      goal: "Reserve a seat",
      participants: JSON.stringify([{ id: "traveller", label: "Traveller", targetRef: "role:traveller" }]),
      secretToken: "must-not-leak",
    };
    await assert.rejects(
      () => rt.call("use-case.create", input),
      (error: unknown) => error instanceof PublicOperationError && error.code === "owner_id_required",
    );
    const receipt = receipts.find(({ operation }) => operation === "use-case.create");
    assert.ok(receipt);
    assert.equal(receipt.outcome, "failed");
    assert.deepEqual(receipt.response, { kind: "validation" });
    const safeArgs = receipt.safeArgs as Record<string, unknown>;
    assert.equal(safeArgs["identifier"], "UC-1");
    assert.equal(safeArgs["name"], "Book a flight");
    assert.equal("ownerId" in safeArgs, false);
    assert.doesNotMatch(JSON.stringify(receipt), /must-not-leak/);
  } finally {
    await rt.kernel.stop();
  }
});

async function seedUserSession(storage: ReturnType<typeof createMemoryGraphStorage>) {
  let tick = "2026-12-20T01:00:00.000Z";
  const rt = createProductManagementRuntime(storage, PRODUCT_MANAGEMENT_PRESET.permissions, () => tick);
  await rt.kernel.start();
  try {
    await rt.call("template.apply", { requestId: "apply-1" });
    const causeId = (
      await rt.call<{ value: { entity: { id: string } } }>("requirement.create", {
        requestId: "r1",
        identifier: "REQ-1",
        statement: "Чистый шаблон",
      })
    ).value.entity.id;
    await rt.call("task.create", {
      causeId,
      requestId: "t1",
      id: "tsk-user-1",
      title: "Запуск релиза",
      status: "todo",
    });
    tick = "2026-12-20T02:00:00.000Z";
    const cfg = await rt.call<{ outcome: string; state: { title: string } }>("template.configure", {
      requestId: "cfg-1",
      settings: { title: "Продукт Альфа", visibleSections: ["task", "requirement", "milestone"] },
    });
    assert.equal(cfg.outcome, "committed");
    assert.equal(cfg.state.title, "Продукт Альфа");
  } finally {
    await rt.kernel.stop();
  }
}
void test("reopening workspace preserves user records and modified settings without re-applying template", async () => {
  const storage = createMemoryGraphStorage();
  await seedUserSession(storage);
  const rt2 = createProductManagementRuntime(
    storage,
    PRODUCT_MANAGEMENT_PRESET.permissions,
    () => "2026-12-20T03:00:00.000Z",
  );
  await rt2.kernel.start();
  try {
    const re = await rt2.call<{
      outcome: string;
      applied: boolean;
      state: { title: string; appliedAt: string; version: number; settings: { visibleSections: string[] } };
    }>("template.apply", { requestId: "apply-2" });
    assert.deepEqual(
      [re.outcome, re.applied, re.state.title, re.state.appliedAt, re.state.version],
      ["already_applied", false, "Продукт Альфа", "2026-12-20T01:00:00.000Z", 2],
    );
    assert.deepEqual(re.state.settings.visibleSections, ["task", "requirement", "milestone"]);
    assert.equal((await rt2.call<{ items: Array<{ id: string }> }>("task.list")).items[0]?.id, "tsk-user-1");
    assert.equal(
      (await rt2.call<{ items: Array<{ identifier: string }> }>("requirement.list")).items[0]?.identifier,
      "REQ-1",
    );
  } finally {
    await rt2.kernel.stop();
  }
});
void test("product-management operations fail closed without permissions", async () => {
  const rt = createProductManagementRuntime(createMemoryGraphStorage(), []);
  await rt.kernel.start();
  try {
    assert.deepEqual(await rt.list(), []);
    await assert.rejects(() => rt.call("template.state"), /Operation not found/);
    await assert.rejects(() => rt.call("template.apply", { requestId: "r1" }), /Operation not found/);
    await assert.rejects(() => rt.call("requirement.list", {}), /Operation not found/);
  } finally {
    await rt.kernel.stop();
  }
});
