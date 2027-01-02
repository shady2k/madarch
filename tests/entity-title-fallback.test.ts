import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import {
  resolveEntityTitle,
  shortenTitle,
  validateSchema,
  type EntitySchema,
} from "../packages/entity-runtime/src/schema.ts";
import { entityRequirement, createEntityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { schema as requirementSchema } from "../plugins/entity/requirement/src/schema.ts";
import { schema as ruleSchema } from "../plugins/entity/rule/src/schema.ts";
import { bodyItemShownInTitle, loadObjectModel } from "../plugins/page/object/src/model.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const SCHEMA_RAW = {
  kind: "doc.requirement",
  entityType: "requirement",
  titleField: "title",
  fields: ["identifier", "title", "statement"],
  fieldRules: {
    identifier: { type: "text" },
    title: { type: "text", nullable: true },
    statement: { type: "text" },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "statement", format: "markdown" }],
  },
};

function makeContext(entity: Record<string, unknown>, schema = SCHEMA_RAW): UiComponentContext {
  const detail = {
    idField: "id",
    inputField: "id",
    entityField: "entity",
    titleField: "title",
    operation: "requirement.get",
  };
  const collection = {
    space: "Entities",
    label: "Requirements",
    columns: ["title", "identifier"],
    schemaOperation: "requirement.schema",
    titleField: "title",
    detail,
  };
  const operations = [
    { name: "requirement.schema", owner: "requirement", entityKind: "doc.requirement", objectRole: "schema" },
    { name: "requirement.get", owner: "requirement", entityKind: "doc.requirement", objectRole: "detail" },
    { name: "requirement.list", owner: "requirement", entityKind: "doc.requirement", objectRole: "rows", collection },
  ] as unknown as UiComponentContext["operations"];
  return {
    operations,
    props: {},
    component: () => () => null,
    invoke: (name: string) =>
      Promise.resolve(name === "requirement.schema" ? schema : { entity, outgoing: [], incoming: [] }),
  } as unknown as UiComponentContext;
}

void test("requirement and rule declare separate nullable title, authoringGuide hints, and bodyFields", () => {
  for (const s of [requirementSchema, ruleSchema]) {
    validateSchema(s);
    assert.equal(s.titleField, "title");
    assert.deepEqual(s.fields.title, { type: "text", nullable: true });
    assert.ok(s.authoringGuide.locales.en.hints.title.includes("title"));
    assert.ok(s.authoringGuide.locales.ru.hints.title.length > 0);
    assert.equal(s.presentation.bodyFields[0].field, "statement");
    assert.equal(s.locales.en["field-title"], "Title");
    assert.equal(s.locales.ru["field-title"], "Название");
  }
});

void test("resolveEntityTitle uses explicit title and falls back to shortened bodyField for legacy records", () => {
  const s = requirementSchema as unknown as EntitySchema;
  assert.equal(
    resolveEntityTitle(s, { identifier: "FR-001", title: "Short title", statement: "Full long statement text." }),
    "Short title",
  );
  const long =
    "The system must preserve every architectural constraint across reloads, restarts, and plugin updates without losing traceability.";
  const fallback = resolveEntityTitle(s, { identifier: "FR-001", statement: long });
  assert.ok(fallback.length <= 80 && fallback.endsWith("…"));
  assert.equal(shortenTitle("Short statement"), "Short statement");
});

void test("loadObjectModel renders distinct title and statement", async () => {
  const entity = {
    id: "req-1",
    entityType: "requirement",
    identifier: "FR-001",
    title: "Fast writes",
    statement: "Writes finish in under 100ms.",
  };
  const loaded = await loadObjectModel(
    makeContext(entity),
    { entityKind: "doc.requirement", id: "req-1" },
    new AbortController().signal,
  );
  assert.equal(loaded.model.title, "Fast writes");
  assert.deepEqual(loaded.model.body, [
    { kind: "value", id: "statement", format: "markdown", value: "Writes finish in under 100ms." },
  ]);
});

void test("loadObjectModel handles legacy nodes with missing title and with title===statement from old runtime", async () => {
  const ref = { entityKind: "doc.requirement", id: "req-1" };
  const signal = new AbortController().signal;
  const shortLegacy = await loadObjectModel(
    makeContext({ id: "req-1", entityType: "requirement", identifier: "FR-001", statement: "Fast writes" }),
    ref,
    signal,
  );
  assert.equal(shortLegacy.model.title, "Fast writes");
  assert.deepEqual(shortLegacy.model.body, []);

  const longText =
    "The system must preserve every architectural constraint across reloads, restarts, and plugin updates without losing traceability.";
  const longLegacyNoTitle = await loadObjectModel(
    makeContext({ id: "req-1", entityType: "requirement", identifier: "FR-001", statement: longText }),
    ref,
    signal,
  );
  assert.ok(longLegacyNoTitle.model.title.length <= 80 && longLegacyNoTitle.model.title.endsWith("…"));
  assert.deepEqual(longLegacyNoTitle.model.body, [
    { kind: "value", id: "statement", format: "markdown", value: longText },
  ]);

  // Node written by the old runtime where stored title equals full long statement.
  const longLegacyMirrored = await loadObjectModel(
    makeContext({ id: "req-1", entityType: "requirement", identifier: "FR-001", title: longText, statement: longText }),
    ref,
    signal,
  );
  assert.ok(longLegacyMirrored.model.title.length <= 80 && longLegacyMirrored.model.title.endsWith("…"));
  assert.deepEqual(longLegacyMirrored.model.body, [
    { kind: "value", id: "statement", format: "markdown", value: longText },
  ]);
});

const TITLE_GROUNDING = {
  blocks: [
    { kind: "field", field: "statement" },
    { kind: "field", field: "secondary" },
  ],
};
const LONG_GROUNDABLE_TITLE =
  "The full acceptance criterion must be visible in the heading even when it is longer than the legacy fallback limit.";
const GROUNDED_REF = { entityKind: "doc.requirement", id: "req-1" };
const GROUNDED_ENTITY = { id: GROUNDED_REF.id, identifier: "FR-001", statement: LONG_GROUNDABLE_TITLE };

void test("the same groundable source field is marked when the heading shows its full text", async () => {
  const entity = { ...GROUNDED_ENTITY, secondary: LONG_GROUNDABLE_TITLE };
  const schema = {
    ...SCHEMA_RAW,
    titleField: "statement",
    grounding: TITLE_GROUNDING,
    fields: [...SCHEMA_RAW.fields, "secondary"],
    fieldRules: { ...SCHEMA_RAW.fieldRules, secondary: { type: "text" } },
    presentation: {
      ...SCHEMA_RAW.presentation,
      bodyFields: [...SCHEMA_RAW.presentation.bodyFields, { field: "secondary", format: "text" }],
    },
  };
  const signal = new AbortController().signal;
  const explicit = await loadObjectModel(makeContext(entity, schema), GROUNDED_REF, signal);
  assert.equal(explicit.model.title, LONG_GROUNDABLE_TITLE);
  assert.deepEqual(
    explicit.model.body.filter(bodyItemShownInTitle).map((item) => item.id),
    ["statement"],
  );
  assert.equal(explicit.model.body.find((item) => item.id === "secondary")?.id, "secondary");
});

void test("fallback, shortened and separate headings preserve the full groundable body", async () => {
  const schema = { ...SCHEMA_RAW, grounding: TITLE_GROUNDING };
  const signal = new AbortController().signal;
  for (const title of [undefined, "Distinct title", LONG_GROUNDABLE_TITLE, "Same short text"]) {
    const statement = title === "Same short text" ? title : LONG_GROUNDABLE_TITLE;
    const separate = await loadObjectModel(
      makeContext({ ...GROUNDED_ENTITY, ...(title === undefined ? {} : { title }), statement }, schema),
      GROUNDED_REF,
      signal,
    );
    assert.equal(separate.model.body.some(bodyItemShownInTitle), false);
    assert.ok(
      separate.model.body.some((item) => item.id === "statement" && item.kind === "value" && item.value === statement),
    );
    if (!title || title === LONG_GROUNDABLE_TITLE) assert.match(separate.model.title, /…$/);
  }
});

function resolveScope(context: OperationContext) {
  return { graphId: context.workspaceId, subject: context.principal.id, revision: context.revision };
}

async function runUpsertRuntime() {
  const harness = createMemoryGraph();
  const reqPlugin = createEntityRequirement({ resolveScope });
  const host = createTestHost("u1", "ws1", ["requirement.read", "requirement.write"]);
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      harness.plugin,
      reqPlugin,
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ prefix: "requirement", owner: "requirement", token: entityRequirement }],
      }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      [reqPlugin.manifest.id]: { read: [graph], provide: reqPlugin.manifest.provides },
      operations: { read: [entityRequirement], provide: [operations] },
    },
  });
  await kernel.start();
  return {
    stop: () => kernel.stop(),
    call: <T>(name: string, input: Record<string, unknown>) =>
      kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<T>,
  };
}

const LONG_TEXT =
  "The system must preserve every architectural constraint across reloads, restarts, and plugin updates without losing traceability.";
const UPDATED_TEXT =
  "Updated requirement statement covering full read/write cycle separation between stored null title and computed fallback.";

void test("Variant B: stores title=null when omitted and recomputes fallback on read after statement update", async () => {
  const rt = await runUpsertRuntime();
  try {
    const noTitle = await rt.call<{ value: { entity: { title: string | null } } }>("requirement.upsert", {
      requestId: "u-null-1",
      identifier: "FR-099",
      statement: LONG_TEXT,
    });
    assert.equal(noTitle.value.entity.title, null);
    const list1 = await rt.call<{ items: Array<{ identifier: string; title: string }> }>("requirement.list", {});
    const row1 = list1.items.find((r) => r.identifier === "FR-099");
    assert.ok(row1 && row1.title.length <= 80 && row1.title.endsWith("…"));

    const updated = await rt.call<{ value: { entity: { title: string | null } } }>("requirement.upsert", {
      requestId: "u-null-2",
      identifier: "FR-099",
      statement: UPDATED_TEXT,
    });
    assert.equal(updated.value.entity.title, null);
    const list2 = await rt.call<{ items: Array<{ identifier: string; title: string }> }>("requirement.list", {});
    assert.ok(list2.items.find((r) => r.identifier === "FR-099")?.title.startsWith("Updated requirement statement"));
  } finally {
    await rt.stop();
  }
});

void test("Variant B: preserves explicit title and resets to null on explicit null", async () => {
  const rt = await runUpsertRuntime();
  try {
    const created = await rt.call<{ value: { entity: { id: string; title: string } } }>("requirement.upsert", {
      requestId: "u-1",
      identifier: "FR-100",
      title: "Explicit title",
      statement: LONG_TEXT,
    });
    assert.equal(created.value.entity.title, "Explicit title");
    const omitted = await rt.call<{ value: { entity: { title: string } } }>("requirement.upsert", {
      requestId: "u-2",
      identifier: "FR-100",
      statement: `${LONG_TEXT} Updated.`,
    });
    assert.equal(omitted.value.entity.title, "Explicit title");
    const cleared = await rt.call<{ value: { entity: { title: string | null } } }>("requirement.upsert", {
      requestId: "u-3",
      identifier: "FR-100",
      title: null,
      statement: LONG_TEXT,
    });
    assert.equal(cleared.value.entity.title, null);
    const afterClear = await rt.call<{ value: { entity: { title: string | null } } }>("requirement.update", {
      requestId: "u-4",
      id: created.value.entity.id,
      patch: { statement: UPDATED_TEXT },
    });
    assert.equal(afterClear.value.entity.title, null);
  } finally {
    await rt.stop();
  }
});

void test("deterministic title: preserves explicit title===statement on status/statement edits without title", async () => {
  const rt = await runUpsertRuntime();
  try {
    const legacy = await rt.call<{ value: { entity: { id: string; title: string } } }>("requirement.upsert", {
      requestId: "u-eq-1",
      identifier: "FR-101",
      title: LONG_TEXT,
      statement: LONG_TEXT,
    });
    assert.equal(legacy.value.entity.title, LONG_TEXT);

    const statusEdited = await rt.call<{ value: { entity: { title: string | null } } }>("requirement.update", {
      requestId: "u-eq-2",
      id: legacy.value.entity.id,
      patch: { status: "active" },
    });
    assert.equal(statusEdited.value.entity.title, LONG_TEXT);

    const stmtEdited = await rt.call<{ value: { entity: { title: string | null } } }>("requirement.update", {
      requestId: "u-eq-3",
      id: legacy.value.entity.id,
      patch: { statement: UPDATED_TEXT },
    });
    assert.equal(stmtEdited.value.entity.title, LONG_TEXT);
  } finally {
    await rt.stop();
  }
});

void test("legacy title===statement renders shortened without duplicate and resets only on explicit null", async () => {
  const rt = await runUpsertRuntime();
  try {
    const legacy = await rt.call<{ value: { entity: { id: string; title: string } } }>("requirement.upsert", {
      requestId: "u-leg-1",
      identifier: "FR-102",
      title: LONG_TEXT,
      statement: LONG_TEXT,
    });
    const model = await loadObjectModel(
      makeContext({
        id: legacy.value.entity.id,
        entityType: "requirement",
        identifier: "FR-102",
        title: LONG_TEXT,
        statement: LONG_TEXT,
      }),
      { entityKind: "doc.requirement", id: legacy.value.entity.id },
      new AbortController().signal,
    );
    assert.ok(model.model.title.length <= 80 && model.model.title.endsWith("…"));
    assert.deepEqual(model.model.body, [{ kind: "value", id: "statement", format: "markdown", value: LONG_TEXT }]);

    const cleared = await rt.call<{ value: { entity: { title: string | null } } }>("requirement.update", {
      requestId: "u-leg-2",
      id: legacy.value.entity.id,
      patch: { title: null },
    });
    assert.equal(cleared.value.entity.title, null);
  } finally {
    await rt.stop();
  }
});
