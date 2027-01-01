import assert from "node:assert/strict";
import { it } from "node:test";
import { PublicOperationError, operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import {
  assertHumanTitle,
  entityExtensions,
  isHumanTitleValidated,
  isTechnicalSlugTitle,
} from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityDocument, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createEntitySymbol, entitySymbol } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const REJECTED_SLUGS: readonly (readonly [string, string?])[] = [
  ["fr-001-autostart-service-evidence", "statement-"],
  ["kernel-cordis-registration", "statement-"],
  ["agent-accept", "statement-"],
  ["autostart_service_evidence"],
  ["сервис_автозапуска"],
  ["автозапуск-сервиса-после-сбоя"],
  ["user_login"],
  ["SCREAMING_SNAKE_CASE"],
  ["statement-b3f8c2a1", "statement-"],
  ["req-42", "req-"],
  ["FR-001"],
  ["fr-01"],
  ["ADR-0003"],
  ["ALX-5820"],
  ["550e8400-e29b-41d4-a716-446655440000"],
];

const ALLOWED_TITLES = [
  "Автозапуск сервиса",
  "FR-001: Автозапуск сервиса",
  "Kernel Cordis registration",
  "Cordis",
  "Authorization",
  "orphan",
  "a",
  "Онлайн-оплата",
  "PostgreSQL",
  "GraphQL",
  "UTF-8",
] as const;

const EXEMPT_SCHEMAS = [
  { kind: "code.file", titleField: "path", fields: { path: { type: "path" } } },
  { kind: "code.symbol", titleField: "name", fields: { name: { type: "text" } } },
  { kind: "code.directory", titleField: "path", fields: { path: { type: "path" } } },
  { kind: "code.module", titleField: "name", fields: { name: { type: "text" } } },
  { kind: "code.repository", titleField: "name", fields: { name: { type: "text" } } },
  { kind: "view.query", titleField: "title", fields: { title: { type: "text" } } },
  { kind: "view.saved-view", titleField: "title", fields: { title: { type: "text" } } },
  { kind: "view.collection", titleField: "name", fields: { name: { type: "text" } } },
  { kind: "doc.statement", titleField: "name", fields: { name: { type: "text" } }, systemConfig: true },
  { kind: "ops.host", titleField: "name", fields: { name: { type: "text" } } },
  { kind: "ops.environment", titleField: "name", fields: { name: { type: "text" } } },
  { kind: "ops.deployment", titleField: "releaseVersion", fields: { releaseVersion: { type: "text" } } },
  { kind: "istqb.test-result", titleField: "executedAt", fields: { executedAt: { type: "timestamp" } } },
] as const;

const SLUG_ERROR_RE = (field: string) =>
  new RegExp(`^Invalid ${field}: technical slug or ID is not allowed\\. Provide a short human-readable title\\.$`);

async function assertSlugValidationError(promise: Promise<unknown>, field: string, rawValue: string) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof PublicOperationError, `expected PublicOperationError, got ${String(err)}`);
    assert.equal(err.code, "validation");
    assert.match(err.message, SLUG_ERROR_RE(field));
    assert.equal(err.message.includes(rawValue), false, "public error message must not echo raw input value");
    return true;
  });
}

void it("rejects machine slugs, Unicode snake_case, UUIDs, and prefixed/code IDs", () => {
  for (const [value, idPrefix] of REJECTED_SLUGS) {
    assert.equal(isTechnicalSlugTitle(value, idPrefix), true, `expected slug rejection for "${value}"`);
  }
});

void it("allows human-readable titles, single words, Cyrillic hyphenated words, and proper nouns", () => {
  for (const value of ALLOWED_TITLES) {
    assert.equal(isTechnicalSlugTitle(value, "statement-"), false, `expected valid title for "${value}"`);
  }
});

void it("validates human-facing text title schemas and exempts technical schemas", () => {
  assert.equal(
    isHumanTitleValidated({ kind: "doc.statement", titleField: "name", fields: { name: { type: "text" } } }),
    true,
  );
  assert.equal(
    isHumanTitleValidated({
      kind: "doc.requirement",
      titleField: "statement",
      fields: { statement: { type: "text" } },
    }),
    true,
  );
  assert.equal(
    isHumanTitleValidated({ kind: "ops.incident", titleField: "name", fields: { name: { type: "text" } } }),
    true,
  );
  for (const schema of EXEMPT_SCHEMAS) {
    assert.equal(isHumanTitleValidated(schema), false, `expected exempt schema for ${schema.kind}`);
    assert.doesNotThrow(() => {
      assertHumanTitle(schema, "fr-001-autostart-service-evidence");
    });
  }
});

void it("throws a safe PublicOperationError without echoing the raw value", async () => {
  const schema = {
    kind: "doc.statement",
    titleField: "name",
    idPrefix: "statement-",
    fields: { name: { type: "text" } },
  } as const;
  const bad = "fr-001-autostart-service-evidence";
  await assertSlugValidationError(
    Promise.resolve().then(() => {
      assertHumanTitle(schema, bad);
    }),
    "name",
    bad,
  );
});

const opts = {
  resolveScope: ({ workspaceId, principal, revision }: OperationContext) => ({
    graphId: workspaceId,
    subject: principal.id,
    revision,
  }),
};

const statementBase = {
  page: "home",
  order: 1,
  text: "Сервис запускается автоматически после перезагрузки",
  language: "ru",
  author: "fixture",
  authorKind: "person",
  availability: "missing",
  support: "unknown",
  acceptance: "proposed",
  freshness: "fresh",
};

const TEST_TOKENS = [
  entityStatement,
  entityDocument,
  entityTask,
  entityAdr,
  entityDiagram,
  entityFile,
  entitySymbol,
] as const;
const TEST_PERMISSIONS = TEST_TOKENS.flatMap((t) => {
  const prefix = t.name.slice(7);
  return [`${prefix}.read`, `${prefix}.write`];
});

const SEED_ITEMS = [
  {
    id: "node:repo-fixture",
    validFrom: "2026-01-01",
    fact: { kind: "node", value: { id: "repo-fixture", entityType: "repository", name: "madarch" } },
  },
  {
    id: "node:file-fixture",
    validFrom: "2026-01-01",
    fact: {
      kind: "node",
      value: { id: "file-fixture", entityType: "file", path: "src/fr-001-autostart-service-evidence.ts" },
    },
  },
  {
    id: "node:doc-fixture",
    validFrom: "2026-01-01",
    fact: {
      kind: "node",
      value: {
        id: "doc-fixture",
        entityType: "document",
        identifier: "runbook-autostart",
        kind: "runbook",
        title: "Руководство по автозапуску",
        content: "Описание запуска",
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        updatedBy: "fixture",
      },
    },
  },
  {
    id: "node:task-fixture",
    validFrom: "2026-01-01",
    fact: {
      kind: "node",
      value: {
        id: "task-fixture",
        entityType: "task",
        title: "Человеческий заголовок",
        tags: [],
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        updatedBy: "fixture",
      },
    },
  },
  {
    id: "node:adr-fixture",
    validFrom: "2026-01-01",
    fact: {
      kind: "node",
      value: {
        id: "adr-fixture",
        entityType: "adr",
        title: "Человеческий заголовок",
        status: "proposed",
        context: "Ctx",
        decision: "Dec",
        tags: [],
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        updatedBy: "fixture",
      },
    },
  },
  {
    id: "node:diagram-fixture",
    validFrom: "2026-01-01",
    fact: {
      kind: "node",
      value: {
        id: "diagram-fixture",
        entityType: "diagram",
        title: "Человеческий заголовок",
        format: "mermaid",
        content: "graph TD;A-->B",
        tags: [],
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        updatedBy: "fixture",
      },
    },
  },
] as const;

async function bootTestKernel() {
  const workspace = "title-validation-test";
  const host = createTestHost("fixture", workspace, TEST_PERMISSIONS);
  const providers = TEST_TOKENS.map((token) => ({ token, owner: token.name.slice(7), prefix: token.name.slice(7) }));
  const entities = [
    createEntityStatement(opts),
    createEntityDocument(opts),
    createEntityTask(opts),
    createEntityAdr(opts),
    createEntityDiagram(opts),
    createEntityFile(opts),
    createEntitySymbol(opts),
  ];
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage({ graphId: workspace, items: SEED_ITEMS }),
      createGraph(),
      ...entities,
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...Object.fromEntries(entities.map((p) => [p.manifest.id, { read: [graph], provide: p.manifest.provides }])),
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
    },
  });
  await kernel.start();
  return kernel;
}

type Invoke = (name: string, input: unknown) => Promise<unknown>;

const BAD_STATEMENT_NAMES = [
  "fr-001-autostart-service-evidence",
  "autostart_service",
  "сервис_автозапуска",
  "автозапуск-сервиса-после-сбоя",
  "statement-b3f8c2a1",
  "FR-001",
] as const;

async function assertDeclarativeEntities(invoke: Invoke) {
  for (const bad of BAD_STATEMENT_NAMES) {
    await assertSlugValidationError(
      invoke("statement.upsert", { ...statementBase, name: bad, requestId: `bad:${bad}` }),
      "name",
      bad,
    );
  }
  const stmt = (await invoke("statement.upsert", {
    ...statementBase,
    name: "Автозапуск сервиса",
    requestId: "good:stmt",
  })) as { outcome?: string; value?: { entity: { name: string } }; gaps?: readonly { code: string }[] };
  if (stmt.value) assert.equal(stmt.value.entity.name, "Автозапуск сервиса");
  else
    assert.ok(
      stmt.gaps?.every((g) => g.code === "unverified_evidence"),
      `unexpected rollback: ${JSON.stringify(stmt)}`,
    );
  await assertSlugValidationError(
    invoke("document.update", {
      id: "doc-fixture",
      expectedVersion: 1,
      patch: { title: "fr-001-autostart-service-evidence" },
      requestId: "bad:doc-update",
    }),
    "title",
    "fr-001-autostart-service-evidence",
  );
}

async function assertCustomEntity(
  invoke: Invoke,
  prefix: string,
  createExtra: Readonly<Record<string, unknown>>,
  badCreate: string,
  badUpdate: string,
) {
  await assertSlugValidationError(
    invoke(`${prefix}.create`, { ...createExtra, title: badCreate, requestId: `${prefix}:bad-create` }),
    "title",
    badCreate,
  );
  await assertSlugValidationError(
    invoke(`${prefix}.update`, {
      id: `${prefix}-fixture`,
      expectedVersion: 1,
      patch: { title: badUpdate },
      requestId: `${prefix}:bad-update`,
    }),
    "title",
    badUpdate,
  );
}

async function assertCodeEntities(invoke: Invoke) {
  const file = (await invoke("file.upsert", {
    ownerId: "repo-fixture",
    path: "src/fr-001-autostart-service-evidence.ts",
    requestId: "file:1",
  })) as { value?: { entity: { id: string } }; gaps?: readonly { code: string }[] };
  if (!file.value)
    assert.ok(
      file.gaps?.every((g) => g.code === "unverified_evidence"),
      `unexpected file rollback: ${JSON.stringify(file)}`,
    );
  const symbol = (await invoke("symbol.upsert", {
    ownerId: file.value?.entity.id ?? "file-fixture",
    name: "autostart_service_evidence",
    symbol_kind: "function",
    requestId: "symbol:1",
  })) as { value?: { entity: { id: string } }; gaps?: readonly { code: string }[] };
  if (!symbol.value)
    assert.ok(
      symbol.gaps?.every((g) => g.code === "unverified_evidence"),
      `unexpected symbol rollback: ${JSON.stringify(symbol)}`,
    );
}

void it("rejects slug titles with a safe validation error across declarative and custom entities", async () => {
  const kernel = await bootTestKernel();
  try {
    const invoke: Invoke = (name, input) => kernel.use(operations, (o) => o.invoke(name, input));
    await assertDeclarativeEntities(invoke);
    await assertCustomEntity(invoke, "task", { causeId: "doc-fixture" }, "FR-001", "autostart_service");
    await assertCustomEntity(invoke, "adr", { context: "Ctx", decision: "Dec" }, "ADR-0003", "сервис_автозапуска");
    await assertCustomEntity(invoke, "diagram", { format: "mermaid", content: "graph TD;A-->B" }, "diag-10", "a_b");
    await assertCodeEntities(invoke);
  } finally {
    await kernel.stop();
  }
});
