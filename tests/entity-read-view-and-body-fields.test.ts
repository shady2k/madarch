import { describe, expect, it } from "bun:test";
import { deriveBodyFields, resolvePresentation } from "../packages/entity-runtime/src/body-fields.ts";
import { readView } from "../packages/entity-runtime/src/operations.ts";
import { schemaView, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import {
  filterComponents,
  projectComponent,
  searchComponents,
  type ComponentEntity,
} from "../plugins/entity/component/src/spec.ts";
import {
  filterDiagrams,
  projectDiagram,
  searchDiagrams,
  type DiagramEntity,
} from "../plugins/entity/diagram/src/spec.ts";
import { projectTask, searchTasks } from "../plugins/entity/task/src/query.ts";
import { TASK_TYPE_RULE, type TaskEntity } from "../plugins/entity/task/src/spec.ts";
import { schema as dataCollectionSchema } from "../plugins/entity/data-collection/src/schema.ts";
import { schema as dataQuerySchema } from "../plugins/entity/data-query/src/schema.ts";

const BASE_META = {
  version: 1,
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
  updatedBy: "test",
  tags: [] as readonly string[],
};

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

function makeSnapshot<T extends { readonly id: string }>(entity: T) {
  return {
    entities: new Map([[entity.id, entity]]),
    nodes: new Map(),
    edges: new Map(),
    nodeIds: new Set([entity.id]),
  };
}

describe("readView projection", () => {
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

describe("component readView alignment", () => {
  it("projects component identically across project/list/search", () => {
    const entity: ComponentEntity = {
      ...BASE_META,
      id: "cmp-1",
      entityType: "component",
      title: "Kernel",
      componentKind: "kernel",
      status: "active",
      description: "Core kernel",
    };
    const snapshot = makeSnapshot(entity);
    const projected = projectComponent(entity);
    expect([projected.shortId, projected.summary, projected.createdBy]).toEqual([null, null, null]);
    expect(filterComponents(snapshot, { limit: 10, offset: 0 }).items).toEqual([projected]);
    expect(searchComponents(snapshot, "kernel", 10).items).toEqual([projected]);
  });
});

describe("diagram readView alignment", () => {
  it("projects diagram identically across project/list/search", () => {
    const entity: DiagramEntity = {
      ...BASE_META,
      id: "dgm-1",
      entityType: "diagram",
      title: "Flow",
      summary: "Main flow",
      format: "mermaid",
      content: "graph TD; A-->B",
      description: "Diagram desc",
    };
    const snapshot = makeSnapshot(entity);
    const projected = projectDiagram(entity);
    expect([projected.shortId, projected.summary, projected.createdBy]).toEqual([null, "Main flow", null]);
    expect(filterDiagrams(snapshot, { limit: 10, offset: 0 }).items).toEqual([projected]);
    expect(searchDiagrams(snapshot, "flow", 10).items).toEqual([projected]);
  });
});

describe("task readView alignment", () => {
  it("projects task identically across project/search with shortId from identifier", () => {
    const entity: TaskEntity = {
      ...BASE_META,
      id: "task-1",
      identifier: "TASK-7",
      entityType: "task",
      title: "Align projections",
      status: "todo",
      priority: "high",
    };
    const snapshot = makeSnapshot(entity);
    const projected = projectTask(entity);
    expect([projected.shortId, projected.summary, projected.createdBy]).toEqual(["TASK-7", null, null]);
    expect(searchTasks(snapshot, "TASK-7", 10).items).toEqual([projected]);
  });
});

describe("profile-based bodyFields", () => {
  it("derives summaryField as markdown and omits titleField/technical/empty", () => {
    expect(deriveBodyFields(baseSchema({ summaryField: "summary" }))).toEqual([
      { field: "summary", format: "markdown" },
    ]);
    expect(deriveBodyFields(baseSchema({ summaryField: "title" }))).toEqual([]);
    expect(deriveBodyFields(baseSchema({ summaryField: "internal" }))).toEqual([]);
    expect(deriveBodyFields(baseSchema())).toEqual([]);
  });

  it("preserves explicit non-empty presentation.bodyFields in resolvePresentation", () => {
    const explicit = Object.freeze([{ field: "custom", format: "markdown" }]);
    const resolved = resolvePresentation(
      baseSchema({
        summaryField: "summary",
        presentation: { version: "1.0.0", acceptsBlocks: false, bodyFields: explicit },
      }),
    );
    expect(resolved.acceptsBlocks).toBe(false);
    expect(resolved.bodyFields).toEqual([{ field: "custom", format: "markdown" }]);
  });

  it("publishes derived presentation.bodyFields from schemaView", () => {
    const view = schemaView(baseSchema({ idPrefix: "SMP", summaryField: "summary" }));
    expect(view.presentation.bodyFields).toEqual([{ field: "summary", format: "markdown" }]);
    expect(view.presentation.acceptsBlocks).toBe(true);
  });

  it("declares valid bodyFields on task, data-collection, and data-query", () => {
    expect(TASK_TYPE_RULE.presentation.bodyFields.map((f) => f.field)).toEqual(["summary", "body"]);
    expect(dataCollectionSchema.presentation.bodyFields.map((f) => f.field)).toEqual(["description"]);
    expect(dataQuerySchema.presentation.bodyFields.map((f) => f.field)).toEqual(["description"]);
  });
});
