import assert from "node:assert/strict";
import { it } from "node:test";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import { seedWikiStatements } from "./statement-seed.ts";
import { graph, graphStorage, GRAPH_EVENTS, graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { isJsonValue, type JsonValue } from "../packages/contracts/object/src/index.ts";
import { operations, operationWriteTransaction, type Operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDocument, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { allowsEntityRelation } from "../apps/madarch/src/entities.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import {
  statementEdges,
  statementEntity,
  statementKernelCalls,
  statementOperations as stmt,
  type StatementCaller,
  type StatementInput,
} from "../test-support/statement-operations.ts";
import { createTestHost } from "./dev-workspace-graph.ts";
const FULL = [
  "statement.read",
  "statement.write",
  "file.read",
  "document.read",
  "adr.read",
  "account.read",
  "person.read",
  "task.read",
  "workspace.owner",
];
const ownerAudit = {
  actor: { kind: "user" as const, id: "fixture", name: "Fixture Owner" },
  via: "web" as const,
  effectivePrincipal: { id: "fixture", revision: "r1", scope: { permissions: FULL } },
};
const opts = {
  resolveScope: ({ workspaceId, principal, revision, audit }: OperationContext) => ({
    graphId: workspaceId,
    subject: principal.id,
    revision,
    audit: audit ?? ownerAudit,
  }),
};
const source = "file-private-composition";
const path = "private/composition.ts";
const evidence = {
  source: "private-source",
  path,
  lineStart: 1,
  lineEnd: 96,
  commitSha: "private-sha",
  digest: "a".repeat(64),
};
const draft = (name: string) => ({
  name,
  page: "home",
  order: 1,
  text: "Plugins are registered",
  language: "en",
  author: "fixture",
  authorKind: "person",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
});
const sourceStorage = (graphId: string) =>
  createMemoryGraphStorage({
    graphId,
    items: [
      ...[source, "file-gate", "file-control"].map((id) => ({
        id: `node:${id}`,
        validFrom: "2026-01-01",
        fact: { kind: "node" as const, value: { id, path, entityType: "file" } },
      })),
      {
        id: "node:account-alice",
        validFrom: "2026-01-01",
        fact: { kind: "node" as const, value: { id: "account-alice", name: "Alice", entityType: "account" } },
      },
      {
        id: "node:person-bob",
        validFrom: "2026-01-01",
        fact: { kind: "node" as const, value: { id: "person-bob", name: "Bob", entityType: "person" } },
      },
      {
        id: "node:task-1",
        validFrom: "2026-01-01",
        fact: { kind: "node" as const, value: { id: "task-1", title: "Task", entityType: "task" } },
      },
      {
        id: "node:adr-1",
        validFrom: "2026-01-01",
        fact: {
          kind: "node" as const,
          value: { id: "adr-1", title: "Use exact relations", status: "accepted", entityType: "adr" },
        },
      },
    ],
  });
async function boot() {
  const workspace = "statement-test";
  const host = createTestHost("fixture", workspace, FULL);
  const providers = [
    entityStatement,
    entityFile,
    entityDocument,
    entityAccount,
    entityPerson,
    entityTask,
    entityAdr,
  ].map((token) => ({
    token,
    owner: token.name.slice(7),
    prefix: token.name.slice(7),
  }));
  const storage = sourceStorage(workspace);
  const registry = createOperations({ host, providers, validator: createContractValidator() });
  const entities = [
    createEntityStatement(opts),
    createEntityFile(opts),
    createEntityDocument(opts),
    createEntityAccount(opts),
    createEntityPerson(opts),
    createEntityTask(opts),
    createEntityAdr(opts),
  ];
  const plugins = [storage, createGraph(allowsEntityRelation), ...entities, registry];
  const grants = {
    "graph-storage-memory": { read: [], provide: [graphStorage] },
    "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    ...Object.fromEntries(
      entities.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
    ),
    operations: { read: providers.map(({ token }) => token), provide: [operations] },
  };
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins,
    grants,
  });
  await kernel.start();
  const invoke = statementKernelCalls((run) => kernel.use(operations, run));
  return { kernel, host, invoke, ...commands(invoke) };
}
function commands(invoke: StatementCaller) {
  const upsert = async (name: string, patch = {}) =>
    (
      await invoke(stmt.upsert, {
        ...draft(name),
        ...patch,
        requestId: crypto.randomUUID(),
      })
    ).value.entity;
  const link = (fromId: string, toId = source, relationType = "grounded-in") =>
    invoke(stmt.link, {
      fromId,
      toId,
      relationType,
      evidence,
      note: "private-note",
      requestId: `link:${fromId}:${toId}:${relationType}`,
    });
  const get = async (id: string) => {
    const raw = await invoke(stmt.get, { id });
    assert.ok(raw);
    return {
      ...raw,
      entity: statementEntity(raw),
      outgoing: statementEdges(raw.outgoing),
      incoming: statementEdges(raw.incoming),
    };
  };
  return { upsert, link, get };
}
const statementId = (row: GraphRow) => statementEntity(row).id;

type Fixture = Awaited<ReturnType<typeof boot>>;
const test = (name: string, run: (f: Fixture) => Promise<void>) =>
  it(name, async () => {
    const f = await boot();
    try {
      await run(f);
    } finally {
      await f.kernel.stop();
    }
  });
void test("rejects a statement write when one fragment reference is malformed", async ({ upsert }) => {
  await assert.rejects(
    upsert("Invalid references", {
      fragmentRefs: JSON.stringify([
        { targetId: source, surface: "Source", occurrence: 0 },
        { targetId: source, surface: "Invalid", occurrence: -1 },
      ]),
    }),
    { code: "statement_fragment_refs_invalid" },
  );
});

async function groundForReview(kernel: Fixture["kernel"], invoke: StatementCaller, statementId: string) {
  const sourceText = "Plugins are registered in composition.ts";
  const realDigest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sourceText))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  await kernel.use(graph, async (g) => {
    await g.apply(
      { graphId: "statement-test", subject: "fixture", revision: "r1", audit: ownerAudit },
      crypto.randomUUID(),
      [
        {
          kind: "node",
          value: {
            id: "doc-review",
            entityType: "document",
            fillMode: "deterministic",
            content: sourceText,
            evidence: { source: "repo", path, commitSha: "private-sha", lineStart: 1, lineEnd: 1 },
          },
        },
      ],
      new AbortController().signal,
    );
  });
  await invoke(stmt.link, {
    fromId: statementId,
    toId: "doc-review",
    relationType: "grounded-in",
    evidence: { source: "repo", path, commitSha: "private-sha", lineStart: 1, lineEnd: 1, digest: realDigest },
    requestId: "ground-review",
  });
}

void test("rewrites the same key and keeps the three judgments independent", async ({
  upsert,
  get,
  invoke,
  kernel,
}) => {
  const before = await upsert("a");
  const after = await upsert("a", { text: "New wording", availability: "missing", support: "orphan" });
  assert.equal(after.id, before.id);
  assert.equal(after.version, before.version + 1);
  const { entity } = await get(after.id);
  assert.deepEqual([entity.availability, entity.support, entity.acceptance], ["missing", "orphan", "proposed"]);
  const result = await invoke(stmt.orphans, { page: "home" });
  assert.deepEqual(result.items.map(statementId), [after.id]);
  await groundForReview(kernel, invoke, after.id);
  const key = { id: after.id, expectedVersion: after.version, requestId: "review" };
  const review = { ...key, patch: { acceptance: "accepted" } };
  await assert.rejects(upsert("Agent accept", { acceptance: "accepted" }), {
    code: "statement_review_version_required",
  });
  await assert.rejects(invoke(stmt.update, { ...key, patch: { fillMode: "agent", acceptance: "accepted" } }));
  await invoke(stmt.update, review);
  assert.equal((await get(after.id)).entity.acceptance, "accepted");
});
void test("invalidates only active grounded dependents with differing evidence", async ({
  upsert,
  link,
  get,
  invoke,
}) => {
  const [dep, control, unlinked] = await Promise.all([upsert("a"), upsert("b"), upsert("c")]);
  const controlBefore = (await get(control.id)).entity;
  await link(dep.id);
  await link(control.id, "file-control");
  await link(unlinked.id);
  await invoke(stmt.unlink, {
    relationType: "grounded-in",
    fromId: unlinked.id,
    toId: source,
    requestId: "unlink",
  });
  const unlinkedAfterUnlink = (await get(unlinked.id)).entity;
  assert.equal(unlinkedAfterUnlink.freshness, "stale");
  assert.equal(unlinkedAfterUnlink.acceptance, "needs-review");
  const ds = await invoke(stmt.dependents, { sourceId: source });
  assert.deepEqual(ds.items.map(statementId), [dep.id]);
  await invoke(stmt.invalidate, { sourceId: source, digest: evidence.digest, requestId: "same" });
  assert.equal((await get(dep.id)).entity.version, dep.version);
  const change = { sourceId: source, digest: "new", reason: "Updated fragment", requestId: "changed" };
  const invalidate = () => invoke(stmt.invalidate, change);
  assert.deepEqual(await invalidate(), { outcome: "committed", invalidatedIds: [dep.id] });
  assert.deepEqual(await invalidate(), { outcome: "committed", invalidatedIds: [] });
  const { entity } = await get(dep.id);
  assert.deepEqual([entity.freshness, entity.version], ["stale", dep.version + 1]);
  assert.deepEqual((await get(control.id)).entity, controlBefore);
  assert.deepEqual((await get(unlinked.id)).entity, unlinkedAfterUnlink);
  const page = await invoke(stmt.page, { page: "home", includeStale: false });
  assert.deepEqual(page.items.map(statementId), [control.id]);
});
void test("requires statement.read and redacts every field of a restricted relation", async (fixture) => {
  const { host, upsert, link, get, invoke } = fixture;
  const row = await upsert("a");
  await link(row.id);
  const orphan = await upsert("orphan", { page: "other" });
  await link(orphan.id, source, "about");
  assert.match(JSON.stringify(await get(row.id)), /private\/composition\.ts/);
  host.set("fixture", "statement-test", ["statement.read"]);
  const marker = [{ redacted: true, status: "restricted" }];
  assert.deepEqual((await get(row.id)).outgoing, marker);
  const { items } = await invoke(stmt.orphans, { page: "other" });
  const [orphanResult] = items;
  assert.ok(orphanResult);
  assert.equal(statementEntity(orphanResult).id, orphan.id);
  assert.deepEqual(orphanResult.outgoing, marker);
  const requests = [
    [stmt.page, { page: "home" }],
    [stmt.orphans, { page: "other" }],
    [stmt.list, {}],
    [stmt.search, { query: row.text }],
    [stmt.dependents, { sourceId: source }],
  ] as const;
  for (const [op, input] of requests) {
    const json = JSON.stringify(await invoke(op, input));
    assert.doesNotMatch(json, /file-private|private[/-]|"(?:lineStart|lineEnd|note)"/);
  }
  host.set("fixture", "statement-test", ["file.read"]);
  for (const [op, input] of requests) await assert.rejects(invoke(op, input), /operation not found/i);
  await assert.rejects(get(row.id), /operation not found/i);
});
void test("does not disclose evidence without authority discovery", async ({ kernel, upsert, link }) => {
  const row = await upsert("undiscoverable");
  await link(row.id);
  const result = await kernel.use(entityStatement, async (provider) => {
    const get = provider.operations.find((o) => o.name === stmt.get.name);
    assert.ok(get);
    return get.handler(
      { id: row.id },
      {
        principal: { id: "fixture" },
        workspaceId: "statement-test",
        revision: "r1",
        opaque: undefined,
        signal: new AbortController().signal,
      },
    );
  });
  assert.deepEqual(graphRow.parse(result).outgoing, [{ redacted: true, status: "restricted" }]);
});
void test("seeds real Git anchors without accepting any proposals; replay does not rewrite them", async ({
  invoke,
  get,
}) => {
  const seedOperations = new Map<string, (input: StatementInput) => Promise<GraphRow>>([
    [stmt.upsert.name, (input) => invoke(stmt.upsert, input)],
    [stmt.link.name, (input) => invoke(stmt.link, input)],
  ]);
  const call: Operations["invoke"] = (name, input) => {
    const operation = seedOperations.get(name);
    assert.ok(operation, `Unexpected seed operation ${name}`);
    const data: Record<string, JsonValue> = {};
    for (const [field, value] of Object.entries(graphRow.parse(input))) {
      assert.ok(isJsonValue(value));
      data[field] = value;
    }
    return operation(data);
  };
  const files = [source, "file-control", "file-gate"] as const;
  const ids = await seedWikiStatements(call, files);
  const read = () => invoke(stmt.page, { page: "home", section: "kernel", language: "ru" });
  await assert.rejects(invoke(stmt.page, { page: "home", unexpected: true }), /Invalid input/);
  const before = await read();
  assert.deepEqual(before.items.map(statementId), ids);
  assert.ok(before.items.every((item) => statementEntity(item).acceptance === "proposed"));
  assert.equal(statementEdges(before.items[0]?.outgoing).length, 1);
  assert.equal(statementEdges(before.items[1]?.outgoing).length, 0);
  assert.equal(statementEdges(before.items[2]?.outgoing).length, 2);
  await seedWikiStatements(call, files);
  assert.deepEqual(await read(), before);
  const registration = before.items.at(0);
  const independent = before.items[2];
  assert.ok(registration && independent);
  await invoke(stmt.invalidate, { sourceId: source, requestId: "changed-composition" });
  assert.equal((await get(statementEntity(registration).id)).entity.freshness, "stale");
  assert.deepEqual(await get(statementEntity(independent).id), independent);
});
void test("enriches statement.get outgoing and incoming edges with readable peer labels", async ({
  upsert,
  link,
  get,
}) => {
  const from = await upsert("From statement");
  const to = await upsert("To statement");
  await link(from.id, to.id, "grounded-in");
  const fromDetail = await get(from.id);
  const toDetail = await get(to.id);
  assert.equal(fromDetail.outgoing[0]?.label, "To statement");
  assert.equal(toDetail.incoming[0]?.label, "From statement");
});

void test("restricts grounded-in via relations.exact, allows ADR, rejects account/person/non-source", async ({
  kernel,
  upsert,
  link,
}) => {
  const row = await upsert("Grounding guard");
  await assert.rejects(link(row.id, "account-alice"), { code: "statement_evidence_target_person_or_account" });
  await assert.rejects(link(row.id, "person-bob"), { code: "statement_evidence_target_person_or_account" });
  await assert.rejects(link(row.id, "task-1"), { code: "statement_evidence_target_invalid" });
  await link(row.id, source);
  await link(row.id, "adr-1");
  for (const allowed of [
    "quote",
    "document",
    "file",
    "symbol",
    "commit",
    "test-result",
    "statement",
    "adr",
    "external-system",
    "research",
    "note",
    "known-issue",
  ]) {
    assert.equal(allowsEntityRelation("grounded-in", "statement", allowed), true, `expected ${allowed} allowed`);
  }
  assert.equal(allowsEntityRelation("grounded-in", "statement", "account"), false);
  assert.equal(allowsEntityRelation("grounded-in", "statement", "person"), false);
  assert.equal(allowsEntityRelation("grounded-in", "statement", "task"), false);
  assert.equal(allowsEntityRelation("grounded-in", "account", "file"), false);
  const scope = { graphId: "statement-test", subject: "fixture", revision: "r1", audit: ownerAudit };
  const direct = (id: string, toId: string) =>
    kernel.use(graph, (g) =>
      g.apply(
        scope,
        id,
        [{ kind: "edge", value: { id, relationType: "grounded-in", fromId: row.id, toId, active: true } }],
        new AbortController().signal,
      ),
    );
  assert.equal((await direct("direct-account", "account-alice")).outcome, "rolled_back");
  assert.equal((await direct("direct-person", "person-bob")).outcome, "rolled_back");
  assert.equal((await direct("direct-task", "task-1")).outcome, "rolled_back");
  assert.equal((await direct("direct-adr", "adr-1")).outcome, "committed");
  assert.equal((await direct("direct-file", source)).outcome, "committed");
});
void test("graph.write rejects grounded-in -> account/person with quote hint and creates no edge", async () => {
  const workspace = "statement-graph-write-test";
  const perms = [
    "statement.read",
    "statement.write",
    "file.read",
    "account.read",
    "person.read",
    "graph.write",
    "workspace.owner",
  ];
  const host = createTestHost("fixture", workspace, perms);
  const providers = [entityStatement, entityFile, entityAccount, entityPerson].map((token) => ({
    token,
    owner: token.name.slice(7),
    prefix: token.name.slice(7),
  }));
  const storage = sourceStorage(workspace);
  const entities = [
    createEntityStatement(opts),
    createEntityFile(opts),
    createEntityAccount(opts),
    createEntityPerson(opts),
  ];
  const gOps = createGraphOperations({
    resolveScope: opts.resolveScope,
    atomicWrites: true,
    onAccessChange: () => () => undefined,
  });
  const registry = createOperations({
    host,
    providers: [...providers, { token: graphOperations, owner: "graph-operations", prefix: "graph" }],
    validator: createContractValidator(),
  });
  const k = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [storage, createGraph(allowsEntityRelation), ...entities, gOps, registry],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...Object.fromEntries(
        entities.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
      "graph-operations": { read: [graph, operations], provide: [graphOperations, operationWriteTransaction] },
      operations: { read: [...providers.map(({ token }) => token), graphOperations], provide: [operations] },
    },
  });
  await k.start();
  try {
    const call = statementKernelCalls((run) => k.use(operations, run));
    const stmtRow = (await call(stmt.upsert, { ...draft("Graph write statement"), requestId: crypto.randomUUID() }))
      .value.entity;
    const rawWrite = (input: unknown) =>
      k.use(operations, (o) => o.invoke("graph.write", input)) as Promise<{
        outcome: string;
        problems?: { code: string; message: string; nextAction: string }[];
      }>;
    for (const [label, toId] of [
      ["account", "account-alice"],
      ["person", "person-bob"],
    ] as const) {
      const res = await rawWrite({
        key: `gw-${label}`,
        writes: [
          {
            type: "statement",
            action: "relation.link",
            input: { relationType: "grounded-in", fromId: stmtRow.id, toId, evidence },
          },
        ],
      });
      assert.equal(res.outcome, "rolled_back");
      assert.equal(res.problems?.[0]?.code, "statement_evidence_target_person_or_account");
      assert.match(res.problems?.[0]?.nextAction ?? "", /quote/i);
      const edges = await k.use(graph, (g) =>
        g.read(
          { graphId: workspace, subject: "fixture", revision: "r1", audit: ownerAudit },
          { edgeEndpointId: stmtRow.id },
          new AbortController().signal,
        ),
      );
      assert.equal(
        edges.items.some((item) => {
          const f = item as { kind?: string; value?: { relationType?: string; toId?: string; active?: boolean } };
          return (
            f.kind === "edge" &&
            f.value?.relationType === "grounded-in" &&
            f.value?.toId === toId &&
            f.value?.active !== false
          );
        }),
        false,
        `expected no grounded-in edge to ${toId}`,
      );
    }
  } finally {
    await k.stop();
  }
});

void test("does not disclose existence or type of hidden grounded-in targets to web users", async ({
  host,
  upsert,
  link,
}) => {
  const row = await upsert("Non disclosure");
  host.set("fixture", "statement-test", ["statement.read", "statement.write", "file.read"]);
  for (const target of ["account-alice", "person-bob", "task-1", "account-missing"]) {
    await assert.rejects(link(row.id, target), { code: "statement_evidence_source_unavailable" });
  }
  await link(row.id, source);
});
