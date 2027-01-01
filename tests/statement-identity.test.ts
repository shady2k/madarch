import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import {
  defineOperation,
  operations,
  scopedOperations,
  type OperationContext,
} from "../packages/contracts/operations/src/index.ts";
import { entityExtensions, entityId } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createPostgresGraphStorage } from "../plugins/storage/graph/src/index.ts";
import { createPostgres } from "../plugins/storage/postgres/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";
import {
  statementEntity,
  statementKernelCalls,
  statementOperations as statements,
  type StatementCaller,
  type StatementInput,
} from "../test-support/statement-operations.ts";

const pgUrl = process.env["MADARCH_TEST_PG_URL"];
const draft = {
  name: "shared",
  page: "home",
  order: 1,
  text: "Shared statement",
  language: "en",
  author: "fixture",
  authorKind: "person",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
};
const resolveStatement = defineOperation<StatementInput, GraphRow>("statement.resolve", (raw) => graphRow.parse(raw));
const deleteStatement = defineOperation<StatementInput, GraphRow>("statement.delete", (raw) => graphRow.parse(raw));
const ownerAudit = {
  actor: { kind: "user" as const, id: "fixture", name: "Fixture Owner" },
  via: "web" as const,
  effectivePrincipal: {
    id: "fixture",
    revision: "r1",
    scope: { permissions: ["statement.read", "statement.write", "workspace.owner"] },
  },
};
const resolveScope = ({ principal, workspaceId, revision, audit }: OperationContext) => ({
  graphId: workspaceId,
  subject: principal.id,
  revision,
  audit: audit ?? ownerAudit,
});
type ScopedUpdate = (input: StatementInput) => Promise<GraphRow>;
type Seed = (kind: "node" | "edge", value: GraphRow) => Promise<void>;
async function withStatements(
  run: (invoke: StatementCaller, seed: Seed, scoped: ScopedUpdate, revoke: () => void) => Promise<void>,
) {
  const graphId = `statement-${crypto.randomUUID()}`;
  const host = createTestHost("fixture", graphId, ["statement.read", "statement.write", "workspace.owner"]);
  const registry = createOperations({
    host,
    validator: createContractValidator(),
    ruleHost: () => host,
    onReceipt: { append: () => undefined },
    providers: [{ token: entityStatement, owner: "statement", prefix: "statement" }],
  });
  const storage = pgUrl
    ? [createPostgres({ connectionString: pgUrl }), createPostgresGraphStorage()]
    : [createMemoryGraphStorage()];
  const plugins = [...storage, createGraph(), createEntityStatement({ resolveScope }), registry];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({
    plugins,
    grants,
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  try {
    const invoke = statementKernelCalls((run) => kernel.use(operations, run));
    const seed: Seed = (kind, value) =>
      kernel.use(graph, async (g) => {
        const scope = { graphId, subject: "fixture", revision: "r1", audit: ownerAudit };
        const result = await g.apply(scope, crypto.randomUUID(), [{ kind, value }], new AbortController().signal);
        assert.equal(result.outcome, "committed");
      });
    await run(invoke, seed, scopedWriter(kernel, graphId), host.revokeAll);
  } finally {
    await kernel.stop();
  }
}

function scopedWriter(kernel: ReturnType<typeof createKernel>, workspaceId: string): ScopedUpdate {
  const binding = { workspaceId, principalId: "fixture", runId: "run-1" };
  const runPrincipal = {
    ...binding,
    automationId: "rule-1",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: [statements.update.name],
    writeOperations: [statements.update.name],
  };
  return (input) =>
    kernel.use(scopedOperations, async (api) =>
      graphRow.parse(
        await api.invoke(
          { ...binding, ruleId: "rule-1", runPrincipal },
          ["statement.write"],
          statements.update.name,
          input,
          new AbortController().signal,
          () => undefined,
        ),
      ),
    );
}

async function readStatement(invoke: StatementCaller, id: string) {
  const detail = await invoke(statements.get, { id });
  assert.ok(detail);
  return statementEntity(detail);
}

void test("statement fragment addresses are optional and round-trip independently of display metadata", () =>
  withStatements(async (invoke) => {
    const legacy = await invoke(statements.upsert, { ...draft, requestId: "legacy" });
    const fields = { fragmentField: "steps", fragmentStepId: "stable-step" };
    const addressed = await invoke(statements.upsert, {
      ...draft,
      ...fields,
      name: "addressed",
      requestId: "addressed",
    });
    const read = (id: string) => readStatement(invoke, id);
    assert.equal((await read(legacy.value.entity.id))["fragmentField"] ?? null, null);
    const id = addressed.value.entity.id;
    await invoke(statements.update, { id, requestId: "rename", patch: { section: "Renamed", order: 2 } });
    const entity = await read(id);
    assert.equal(entity["fragmentField"], fields.fragmentField);
    assert.equal(entity["fragmentStepId"], fields.fragmentStepId);
  }));

void test("statement identity is independent of the legacy page", () =>
  withStatements(async (invoke) => {
    const first = await invoke(statements.upsert, { ...draft, requestId: "one" });
    const second = await invoke(statements.upsert, { ...draft, page: "adr", requestId: "two" });
    assert.equal(first.value.entity.id, second.value.entity.id);
    const resolved = statementEntity(await invoke(resolveStatement, { name: draft.name }));
    assert.equal(resolved.id, second.value.entity.id);
    assert.equal(resolved.page, "adr");
  }));

void test("an existing legacy name never acquires a second identity", () =>
  withStatements(async (invoke, seed) => {
    const id = await entityId("statement", ["archived", "legacy", null]);
    await seed("node", { ...draft, id, entityType: "statement", name: "legacy", page: "archived" });
    await assert.rejects(invoke(statements.upsert, { ...draft, name: "legacy", requestId: "duplicate" }), {
      code: "statement_legacy_name",
    });
    const list = await invoke(statements.list, {});
    assert.equal(list.total, 1);
  }));

void test("statement delete requires the current version and no live relations, even if hidden", () =>
  withStatements(async (invoke, seed) => {
    const {
      value: { entity },
    } = await invoke(statements.upsert, { ...draft, requestId: "create" });
    const remove = (expectedVersion: number) =>
      invoke(deleteStatement, { id: entity.id, expectedVersion, requestId: `delete:${String(expectedVersion)}` });
    assert.deepEqual(await remove(entity.version + 1), { outcome: "rolled_back", conflict: "version" });
    const edge = { id: "hidden-edge", relationType: "has-statement", fromId: "hidden-block", toId: entity.id };
    await seed("node", { id: edge.fromId, entityType: "block", version: 1 });
    await seed("edge", { ...edge, version: 1, active: true });
    assert.deepEqual(await remove(entity.version), { outcome: "rolled_back", conflict: "relations" });
    await seed("edge", { ...edge, version: 2, active: false });
    assert.deepEqual(await remove(entity.version), { outcome: "committed" });
    assert.equal(await invoke(statements.get, { id: entity.id }), null);
  }));

async function seedDocAndGround(invoke: StatementCaller, seed: Seed, stmtId: string) {
  const text = "Shared statement source excerpt";
  const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  await seed("node", { id: "doc-src", entityType: "document", fillMode: "deterministic", content: text, evidence: ev });
  const linked = await invoke(statements.link, {
    requestId: `ground-${stmtId}`,
    relationType: "grounded-in",
    fromId: stmtId,
    toId: "doc-src",
    evidence: { ...ev, digest },
  });
  assert.equal(linked.outcome, "committed");
}

void test("only the authorized participant can accept the exact version", () =>
  withStatements(async (invoke, seed, scoped, revoke) => {
    const {
      value: { entity },
    } = await invoke(statements.upsert, { ...draft, requestId: "create" });
    await seedDocAndGround(invoke, seed, entity.id);
    const review = {
      id: entity.id,
      expectedVersion: entity.version,
      patch: { acceptance: "accepted" },
      requestId: "review",
    };
    const read = () => readStatement(invoke, entity.id);
    await assert.rejects(scoped(review), { code: "agent_changes_must_be_proposed" });
    assert.equal((await read()).acceptance, "proposed");
    const edit = { ...review, requestId: "edit", patch: { text: "New wording" } };
    assert.equal((await invoke(statements.update, edit)).outcome, "committed");
    assert.deepEqual(await invoke(statements.update, review), { outcome: "rolled_back", conflict: "version" });
    const current = { ...review, expectedVersion: entity.version + 1, requestId: "review-current" };
    assert.equal((await invoke(statements.update, current)).outcome, "committed");
    assert.equal((await read()).acceptance, "accepted");
    revoke();
    await assert.rejects(read(), /operation not found/i);
    await assert.rejects(invoke(statements.update, current), /operation not found/i);
  }));

void test("page reads distinguish accepted facts, proposals, and stale facts on the server", () =>
  withStatements(async (invoke, seed, _scoped, revoke) => {
    await seed("node", { ...draft, id: "current", entityType: "statement", acceptance: "accepted" });
    await seed("node", { ...draft, id: "suggestion", entityType: "statement" });
    await seed("node", { ...draft, id: "old", entityType: "statement", acceptance: "accepted", freshness: "stale" });
    const select = async (acceptance: string, freshness?: string) => {
      const result = await invoke(statements.page, {
        page: "home",
        acceptance,
        ...(freshness === undefined ? {} : { freshness }),
        includeRelations: false,
      });
      return result.items.map((item) => statementEntity(item).id);
    };
    assert.deepEqual(await select("accepted", "fresh"), ["current"]);
    assert.deepEqual(await select("proposed"), ["suggestion"]);
    assert.deepEqual(await select("accepted", "stale"), ["old"]);
    revoke();
    await assert.rejects(select("accepted", "fresh"), /operation not found/i);
  }));

for (const [label, delegated, patch, expectedVersion] of [
  ["delegated edit without a proposal", true, { text: "Changed wording" }, 2],
  ["agent edit without a proposal", false, { fillMode: "agent", text: "Changed wording" }, 2],
  ["acceptance without a version", false, { acceptance: "accepted" }, undefined],
  ["acceptance with version zero", false, { acceptance: "accepted" }, 0],
] as const) {
  void test(`rejects ${label} and preserves the accepted statement`, () =>
    withStatements(async (invoke, seed, scoped) => {
      const {
        value: { entity },
      } = await invoke(statements.upsert, { ...draft, requestId: "create" });
      await seedDocAndGround(invoke, seed, entity.id);
      const accepted = await invoke(statements.update, {
        id: entity.id,
        expectedVersion: entity.version,
        patch: { acceptance: "accepted" },
        requestId: "accept",
      });
      assert.equal(accepted.outcome, "committed");
      const read = () => invoke(statements.get, { id: entity.id });
      const before = await read();
      const update = delegated ? scoped : (input: StatementInput) => invoke(statements.update, input);
      await assert.rejects(
        update({
          id: entity.id,
          patch,
          ...(expectedVersion === undefined ? {} : { expectedVersion }),
          requestId: "try",
        }),
        {
          code:
            expectedVersion === 0
              ? "validation"
              : expectedVersion === undefined
                ? "statement_review_version_required"
                : "agent_changes_must_be_proposed",
        },
      );
      assert.deepEqual(await read(), before);
    }));
}
