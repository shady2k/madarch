import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityRule } from "../plugins/entity/rule/src/index.ts";
import { createEntityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDeployment } from "../plugins/entity/deployment/src/index.ts";
import { createEntityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityBoundedContext } from "../plugins/entity/bounded-context/src/index.ts";
import { createEntityContract } from "../plugins/entity/contract/src/index.ts";
import { createEntityCrosscuttingConcept } from "../plugins/entity/crosscutting-concept/src/index.ts";
import { createEntityDomain } from "../plugins/entity/domain/src/index.ts";
import { createEntityEnvironment } from "../plugins/entity/environment/src/index.ts";
import { createEntityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { createEntityHost } from "../plugins/entity/host/src/index.ts";
import { createEntityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityApiOperation } from "../plugins/entity/api-operation/src/index.ts";
import { createEntityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityStatement } from "../plugins/entity/statement/src/index.ts";
import { createEntityTask } from "../plugins/entity/task/src/index.ts";
import { createEntityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET, createProductManagement } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const ALL_PREFIXES = [
  "statement",
  "task",
  "requirement",
  "use-case",
  "milestone",
  "adr",
  "open-question",
  "rule",
  "diagram",
  "component",
  "glossary-term",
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
] as const;
const scopeOf = (ctx: OperationContext) => ({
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
const PM_GRANTS = {
  "graph-storage-memory": { read: [], provide: [graphStorage.name] },
  "system.graph": { read: [graphStorage.name], provide: [graph.name] },
  ...PRODUCT_MANAGEMENT_PRESET.grants,
  operations: {
    read: PRODUCT_MANAGEMENT_PRESET.providerBindings.map(({ token }) => token.name),
    provide: ["operations"],
  },
};
function entityPlugins(opts: { resolveScope: typeof scopeOf; now: () => string }) {
  return [
    createEntityTask(opts),
    createEntityStatement(opts),
    createEntityRequirement(opts),
    createEntityUseCase(opts),
    createEntityMilestone(opts),
    createEntityAdr(opts),
    createEntityOpenQuestion(opts),
    createEntityRule(opts),
    createEntityDiagram(opts),
    createEntityComponent(opts),
    createEntityGlossaryTerm(opts),
    createEntityPerson(opts),
    createEntityEnvironment(opts),
    createEntityDeployment(opts),
    createEntityHost(opts),
    createEntitySoftwareSystem(opts),
    createEntityCrosscuttingConcept(opts),
    createEntityDomain(opts),
    createEntityBoundedContext(opts),
    createEntityContract(opts),
    createEntityApiOperation(opts),
  ];
}
export function createProductManagementRuntime(
  storage: ReturnType<typeof createMemoryGraphStorage>,
  permissions: readonly string[],
  now = () => "2026-12-20T00:00:00.000Z",
) {
  const opts = { resolveScope: scopeOf, now };
  const kernel = createKernel({
    plugins: [
      storage,
      createGraph(),
      ...entityPlugins(opts),
      createProductManagement(opts),
      createOperations({ host: hostOf(permissions), providers: PRODUCT_MANAGEMENT_PRESET.providerBindings }),
    ],
    grants: PM_GRANTS,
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
void test("product-management template creates clean workspace with all 21 entities and excludes document", async () => {
  const rt = createProductManagementRuntime(createMemoryGraphStorage(), PRODUCT_MANAGEMENT_PRESET.permissions);
  await rt.kernel.start();
  try {
    const state = await rt.call<{ preset: { views: unknown } }>("template.state");
    assert.deepEqual(state.preset.views, PRODUCT_MANAGEMENT_PRESET.views);
    const preset = await rt.call<{ id: string; title: string; sections: Array<{ id: string }> }>("template.describe");
    assert.deepEqual(
      [preset.id, preset.title, preset.sections.length],
      ["product-management", "Product management", 21],
    );
    assert.ok(!preset.sections.some((section) => section.id === "document"));
    assert.ok(!PRODUCT_MANAGEMENT_PRESET.permissions.includes("document.read"));
    const applied = await rt.call<{ outcome: string; applied: boolean }>("template.apply", { requestId: "apply-1" });
    assert.deepEqual([applied.outcome, applied.applied], ["committed", true]);
    for (const prefix of ALL_PREFIXES) {
      assert.deepEqual((await rt.call<{ items: unknown[] }>(`${prefix}.list`, {})).items, []);
    }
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
    await rt.call("task.create", { requestId: "t1", id: "tsk-user-1", title: "Запуск релиза", status: "todo" });
    await rt.call("requirement.create", { requestId: "r1", identifier: "REQ-1", statement: "Чистый шаблон" });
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
