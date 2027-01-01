import { describe, expect, it } from "bun:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import {
  operations,
  type OperationContext,
  type OperationProvider,
} from "../packages/contracts/operations/src/index.ts";
import { deriveBodyFields, resolvePresentation } from "../packages/entity-runtime/src/body-fields.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { readView } from "../packages/entity-runtime/src/operations.ts";
import { schemaView, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { schema as ciJobSchema } from "../plugins/entity/ci-job/src/schema.ts";
import { schema as ciWorkflowSchema } from "../plugins/entity/ci-workflow/src/schema.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { schema as contractSchema } from "../plugins/entity/contract/src/schema.ts";
import { schema as dataCollectionSchema } from "../plugins/entity/data-collection/src/schema.ts";
import { schema as dataQuerySchema } from "../plugins/entity/data-query/src/schema.ts";
import { schema as defectSchema } from "../plugins/entity/defect/src/schema.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { schema as knownIssueSchema } from "../plugins/entity/known-issue/src/schema.ts";
import { schema as reviewFindingSchema } from "../plugins/entity/review-finding/src/schema.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { TASK_TYPE_RULE } from "../plugins/entity/task/src/spec.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

async function withEntityKernel(
  prefix: string,
  token: ServiceToken<OperationProvider>,
  plugin: Plugin,
  fn: (invoke: (name: string, input: Record<string, unknown>) => Promise<unknown>) => Promise<void>,
  seedNodes: readonly Record<string, unknown>[] = [],
): Promise<void> {
  const host = createTestHost("owner", "presentation", [`${prefix}.read`, `${prefix}.write`]);
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraph("presentation").plugin,
      plugin,
      createOperations({ host, providers: [{ prefix, owner: prefix, token }], validator: createContractValidator() }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: [token], provide: [operations] },
      [plugin.manifest.id]: { read: [graph], provide: plugin.manifest.provides },
    },
  });
  await kernel.start();
  try {
    if (seedNodes.length > 0) {
      await kernel.use(graph, async (g) => {
        await g.apply(
          { graphId: "presentation", revision: "r1", subject: "owner" },
          "seed",
          seedNodes.map((value) => ({ kind: "node" as const, value })),
          new AbortController().signal,
        );
      });
    }
    await kernel.use(operations, async (api) => {
      await fn((name, input) => api.invoke(name, input));
    });
  } finally {
    await kernel.stop();
  }
}

function baseSchema(overrides: Partial<EntitySchema> = {}): EntitySchema {
  return {
    prefix: "sample",
    catalogId: "test.sample",
    kind: "test.sample",
    title: "Sample",
    menu: "Samples",
    titleField: "title",
    key: ["title"],
    fields: {
      identifier: { type: "text" },
      title: { type: "text" },
      summary: { type: "text", nullable: true },
      internal: { type: "text", technical: true },
    },
    relations: { out: [], in: [] },
    ...overrides,
  };
}

describe("readView projection", () => {
  it("only exposes confirmations tied to a numeric record version", () => {
    expect(readView({}, { confirmation: {} })).not.toHaveProperty("confirmation");
    expect(readView({}, { version: "2", confirmation: { version: "2" } })).not.toHaveProperty("confirmation");
    expect(readView({}, { version: 2, confirmation: { version: 1 } })).not.toHaveProperty("confirmation");
    const confirmation = { version: 2, by: "owner" };
    expect(readView({}, { version: 2, confirmation })).toHaveProperty("confirmation", confirmation);
  });

  it("preserves node summary when summaryField is not configured", () => {
    const out = readView({}, { id: "n1", title: "Hello", summary: "Keep me" });
    expect(out.shortId).toBeNull();
    expect(out.summary).toBe("Keep me");
    expect(out.createdBy).toBeNull();
  });

  it("returns null summary when neither summaryField nor node.summary exists", () => {
    const out = readView({}, { id: "n1", title: "Hello" });
    expect(out.shortId).toBeNull();
    expect(out.summary).toBeNull();
    expect(out.createdBy).toBeNull();
  });

  it("maps summary from summaryField and shortId from identifier when idPrefix is set", () => {
    const out = readView(
      { idPrefix: "TASK", summaryField: "description" },
      { id: "n1", identifier: "TASK-42", description: "Body summary", createdBy: "alice" },
    );
    expect(out.shortId).toBe("TASK-42");
    expect(out.summary).toBe("Body summary");
    expect(out.createdBy).toBe("alice");
  });

  it("returns null shortId when idPrefix is absent even if identifier is present", () => {
    const out = readView({ summaryField: "summary" }, { id: "n1", identifier: "IGN-1", summary: "Hi" });
    expect(out.shortId).toBeNull();
    expect(out.summary).toBe("Hi");
  });
});

async function expectAligned(
  prefix: string,
  invoke: (name: string, input: Record<string, unknown>) => Promise<unknown>,
  id: string,
  query: string,
  expectedView: readonly [string | null, string | null, string | null],
): Promise<void> {
  const listRes = (await invoke(`${prefix}.list`, { limit: 10, offset: 0 })) as { items: Record<string, unknown>[] };
  const searchRes = (await invoke(`${prefix}.search`, { query, limit: 10 })) as { items: Record<string, unknown>[] };
  const getRes = (await invoke(`${prefix}.get`, { id })) as { entity: Record<string, unknown> };
  expect([getRes.entity.shortId, getRes.entity.summary, getRes.entity.createdBy]).toEqual([...expectedView]);
  expect(listRes.items).toEqual([getRes.entity]);
  expect(searchRes.items).toEqual([getRes.entity]);
}

async function checkComponentAlignment(): Promise<void> {
  const seed = [{ id: "svc-1", entityType: "service", name: "Core", title: "Core", version: 1 }];
  await withEntityKernel(
    "component",
    entityComponent,
    createEntityComponent({ resolveScope }),
    async (invoke) => {
      const res = (await invoke("component.create", {
        requestId: "cmp-create-1",
        title: "Kernel",
        ownerId: "svc-1",
        componentKind: "kernel",
        status: "active",
        description: "Core kernel",
      })) as { outcome: string; value: { entity: { id: string } } };
      expect(res.outcome).toBe("committed");
      await expectAligned("component", invoke, res.value.entity.id, "kernel", [null, null, null]);
    },
    seed,
  );
}

async function checkDiagramAlignment(): Promise<void> {
  await withEntityKernel("diagram", entityDiagram, createEntityDiagram({ resolveScope }), async (invoke) => {
    const res = (await invoke("diagram.create", {
      requestId: "dgm-create-1",
      title: "Flow",
      summary: "Main flow",
      format: "mermaid",
      content: "graph TD; A-->B",
      description: "Diagram desc",
    })) as { outcome: string; value: { entity: { id: string } } };
    expect(res.outcome).toBe("committed");
    await expectAligned("diagram", invoke, res.value.entity.id, "flow", [null, "Main flow", null]);
  });
}

async function checkTaskAlignment(): Promise<void> {
  await withEntityKernel("task", entityTask, createEntityTask({ resolveScope }), async (invoke) => {
    const res = (await invoke("task.create", {
      causeId: "fixture-cause",
      requestId: "task-create-1",
      title: "Align projections",
      status: "todo",
      priority: "high",
    })) as { outcome: string; value: { entity: { id: string; identifier: string } } };
    expect(res.outcome).toBe("committed");
    const { id, identifier } = res.value.entity;
    expect(identifier).toMatch(/^TASK-\d+$/);
    await expectAligned("task", invoke, id, identifier, [identifier, null, null]);
  });
}

describe("registered list/search/get readView alignment", () => {
  it("aligns component.list, component.search, and component.get", checkComponentAlignment);
  it("aligns diagram.list, diagram.search, and diagram.get", checkDiagramAlignment);
  it("aligns task.list, task.search, and task.get with shortId from identifier", checkTaskAlignment);
});

function checkNonBlockProseSchemas(): void {
  const defect = schemaView(defectSchema as unknown as EntitySchema);
  const knownIssue = schemaView(knownIssueSchema as unknown as EntitySchema);
  const reviewFinding = schemaView(reviewFindingSchema as unknown as EntitySchema);
  expect([defect.presentation.acceptsBlocks, defect.presentation.bodyFields]).toEqual([
    false,
    [
      { field: "steps", format: "markdown" },
      { field: "expected", format: "markdown" },
      { field: "actual", format: "markdown" },
    ],
  ]);
  expect([knownIssue.presentation.acceptsBlocks, knownIssue.presentation.bodyFields]).toEqual([
    false,
    [
      { field: "symptom", format: "markdown" },
      { field: "fix", format: "markdown" },
    ],
  ]);
  expect([reviewFinding.presentation.acceptsBlocks, reviewFinding.presentation.bodyFields]).toEqual([
    false,
    [
      { field: "description", format: "markdown" },
      { field: "recommendation", format: "markdown" },
    ],
  ]);
}

function checkRealTechnicalSchemas(): void {
  const wf = schemaView(ciWorkflowSchema as unknown as EntitySchema);
  const job = schemaView(ciJobSchema as unknown as EntitySchema);
  const contract = schemaView(contractSchema as unknown as EntitySchema);
  expect([wf.presentation.acceptsBlocks, wf.presentation.bodyFields]).toEqual([false, []]);
  expect([job.presentation.acceptsBlocks, job.presentation.bodyFields]).toEqual([
    false,
    [
      { field: "steps", format: "plain" },
      { field: "uses", format: "plain" },
    ],
  ]);
  expect([contract.presentation.acceptsBlocks, contract.presentation.bodyFields]).toEqual([false, []]);
  expect(TASK_TYPE_RULE.presentation.bodyFields.map((f) => f.field)).toEqual(["summary", "body"]);
  expect(dataCollectionSchema.presentation.bodyFields.map((f) => f.field)).toEqual(["description"]);
  expect(dataQuerySchema.presentation.bodyFields.map((f) => f.field)).toEqual(["description"]);
}

describe("profile-based bodyFields and acceptsBlocks", () => {
  it("does not derive markdown bodyFields from bare summaryField", () => {
    expect(deriveBodyFields(baseSchema({ summaryField: "summary" }))).toEqual([]);
    expect(deriveBodyFields(baseSchema({ summaryField: "title" }))).toEqual([]);
    expect(deriveBodyFields(baseSchema({ summaryField: "internal" }))).toEqual([]);
    expect(deriveBodyFields(baseSchema())).toEqual([]);
  });

  it("preserves explicit bodyFields and keeps acceptsBlocks false by default", () => {
    const explicit = Object.freeze([{ field: "custom", format: "markdown" }]);
    const resolved = resolvePresentation(
      baseSchema({
        summaryField: "summary",
        presentation: { version: "1.0.0", acceptsBlocks: false, bodyFields: explicit },
      }),
    );
    expect([resolved.acceptsBlocks, resolved.bodyFields]).toEqual([false, [{ field: "custom", format: "markdown" }]]);
    const view = schemaView(baseSchema({ idPrefix: "SMP", summaryField: "summary" }));
    expect([view.presentation.acceptsBlocks, view.presentation.bodyFields]).toEqual([false, []]);
  });

  it("publishes declared navigation metadata even when body fields are omitted", () => {
    const presentation = schemaView(
      baseSchema({
        presentation: {
          version: "1.0.0",
          acceptsBlocks: true,
          selfEmbed: true,
          navigationSourceField: "summary",
        },
      }),
    ).presentation;
    expect(presentation).toEqual({
      version: "1.0.0",
      acceptsBlocks: true,
      bodyFields: [],
      selfEmbed: true,
      navigationSourceField: "summary",
    });
  });

  it("handles real technical and explicit-body schemas", checkRealTechnicalSchemas);

  it(
    "keeps acceptsBlocks false while preserving bodyFields for defect, known-issue, and review-finding",
    checkNonBlockProseSchemas,
  );
});
