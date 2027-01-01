import assert from "node:assert/strict";
import { it } from "node:test";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import { seedWikiStatements } from "./statement-seed.ts";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";
const FULL = ["statement.read", "statement.write", "file.read", "workspace.owner"];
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
type Row = ReturnType<typeof draft> & { id: string; version: number };
type Detail = { entity: Row; outgoing: unknown[]; incoming: unknown[] };
const sourceStorage = (graphId: string) =>
  createMemoryGraphStorage({
    graphId,
    items: [source, "file-gate", "file-control"].map((id) => ({
      id: `node:${id}`,
      validFrom: "2026-01-01",
      fact: { kind: "node", value: { id, path, entityType: "file" } },
    })),
  });
async function boot() {
  const workspace = "statement-test";
  const host = createTestHost("fixture", workspace, FULL);
  const providers = [entityStatement, entityFile].map((token) => ({
    token,
    owner: token.name.slice(7),
    prefix: token.name.slice(7),
  }));
  const storage = sourceStorage(workspace);
  const registry = createOperations({ host, providers, validator: createContractValidator() });
  const entities = [createEntityStatement(opts), createEntityFile(opts)];
  const plugins = [storage, createGraph(), ...entities, registry];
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
  const invoke = <T>(name: string, input: unknown): Promise<T> =>
    kernel.use(operations, (o) => o.invoke(name, input)) as Promise<T>;
  return { kernel, host, invoke, ...commands(invoke) };
}
function commands(invoke: <T>(name: string, input: unknown) => Promise<T>) {
  const upsert = async (name: string, patch = {}) =>
    (
      await invoke<{ value: { entity: Row } }>("statement.upsert", {
        ...draft(name),
        ...patch,
        requestId: crypto.randomUUID(),
      })
    ).value.entity;
  const link = (fromId: string, toId = source, relationType = "grounded-in") =>
    invoke("statement.relation.link", {
      fromId,
      toId,
      relationType,
      evidence,
      note: "private-note",
      requestId: `link:${fromId}:${toId}:${relationType}`,
    });
  const get = (id: string) => invoke<Detail>("statement.get", { id });
  return { upsert, link, get };
}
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
    upsert("invalid-refs", {
      fragmentRefs: JSON.stringify([
        { targetId: source, surface: "Source", occurrence: 0 },
        { targetId: source, surface: "Invalid", occurrence: -1 },
      ]),
    }),
    { code: "statement_fragment_refs_invalid" },
  );
});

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
  const result = await invoke<{ items: Detail[] }>("statement.orphans", { page: "home" });
  assert.deepEqual(
    result.items.map((v) => v.entity.id),
    [after.id],
  );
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
  await invoke("statement.relation.link", {
    fromId: after.id,
    toId: "doc-review",
    relationType: "grounded-in",
    evidence: { source: "repo", path, commitSha: "private-sha", lineStart: 1, lineEnd: 1, digest: realDigest },
    requestId: "ground-review",
  });
  const key = { id: after.id, expectedVersion: after.version, requestId: "review" };
  const review = { ...key, patch: { acceptance: "accepted" } };
  await assert.rejects(upsert("agent-accept", { acceptance: "accepted" }), {
    code: "statement_review_version_required",
  });
  await assert.rejects(invoke("statement.update", { ...key, patch: { fillMode: "agent", acceptance: "accepted" } }));
  await invoke("statement.update", review);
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
  await invoke("statement.relation.unlink", {
    relationType: "grounded-in",
    fromId: unlinked.id,
    toId: source,
    requestId: "unlink",
  });
  const unlinkedAfterUnlink = (await get(unlinked.id)).entity;
  assert.equal(unlinkedAfterUnlink.freshness, "stale");
  assert.equal(unlinkedAfterUnlink.acceptance, "needs-review");
  const ds = await invoke<{ items: Detail[] }>("statement.dependents", { sourceId: source });
  assert.deepEqual(
    ds.items.map((v) => v.entity.id),
    [dep.id],
  );
  await invoke("statement.invalidate-source", { sourceId: source, digest: evidence.digest, requestId: "same" });
  assert.equal((await get(dep.id)).entity.version, dep.version);
  const change = { sourceId: source, digest: "new", reason: "Updated fragment", requestId: "changed" };
  const invalidate = () => invoke("statement.invalidate-source", change);
  assert.deepEqual(await invalidate(), { outcome: "committed", invalidatedIds: [dep.id] });
  assert.deepEqual(await invalidate(), { outcome: "committed", invalidatedIds: [] });
  const { entity } = await get(dep.id);
  assert.deepEqual([entity.freshness, entity.version], ["stale", dep.version + 1]);
  assert.deepEqual((await get(control.id)).entity, controlBefore);
  assert.deepEqual((await get(unlinked.id)).entity, unlinkedAfterUnlink);
  const page = await invoke<{ items: Detail[] }>("statement.page", { page: "home", includeStale: false });
  assert.deepEqual(
    page.items.map((v) => v.entity.id),
    [control.id],
  );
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
  const { items } = await invoke<{ items: Detail[] }>("statement.orphans", { page: "other" });
  assert.equal(items[0]?.entity.id, orphan.id);
  assert.deepEqual(items[0].outgoing, marker);
  const requests = [
    ["page", { page: "home" }],
    ["orphans", { page: "other" }],
    ["list", {}],
    ["search", { query: row.text }],
    ["dependents", { sourceId: source }],
  ] as const;
  for (const [op, input] of requests) {
    const json = JSON.stringify(await invoke(`statement.${op}`, input));
    assert.doesNotMatch(json, /file-private|private[/-]|"(?:lineStart|lineEnd|note)"/);
  }
  host.set("fixture", "statement-test", ["file.read"]);
  for (const [op, input] of requests) await assert.rejects(invoke(`statement.${op}`, input), /operation not found/i);
  await assert.rejects(get(row.id), /operation not found/i);
});
void test("does not disclose evidence without authority discovery", async ({ kernel, upsert, link }) => {
  const row = await upsert("undiscoverable");
  await link(row.id);
  const result = await kernel.use(entityStatement, async (provider) => {
    const get = provider.operations.find((o) => o.name === "statement.get");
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
  assert.deepEqual((result as Detail).outgoing, [{ redacted: true, status: "restricted" }]);
});
void test("seeds real Git anchors without accepting any proposals; replay does not rewrite them", async ({
  invoke,
  get,
}) => {
  const call = (name: string, i: unknown) => invoke(name, i);
  const files = [source, "file-control", "file-gate"] as const;
  const ids = await seedWikiStatements(call, files);
  const read = () => invoke<{ items: Detail[] }>("statement.page", { page: "home", section: "kernel", language: "ru" });
  await assert.rejects(invoke("statement.page", { page: "home", unexpected: true }), /Invalid input/);
  const before = await read();
  assert.deepEqual(
    before.items.map(({ entity }) => entity.id),
    ids,
  );
  assert.ok(before.items.every(({ entity }) => entity.acceptance === "proposed"));
  assert.equal(before.items[0]?.outgoing.length, 1);
  assert.equal(before.items[1]?.outgoing.length, 0);
  assert.equal(before.items[2]?.outgoing.length, 2);
  await seedWikiStatements(call, files);
  assert.deepEqual(await read(), before);
  const registration = before.items.at(0);
  const independent = before.items[2];
  assert.ok(registration && independent);
  await invoke("statement.invalidate-source", { sourceId: source, requestId: "changed-composition" });
  assert.equal((await get(registration.entity.id)).entity.freshness, "stale");
  assert.deepEqual(await get(independent.entity.id), independent);
});
void test("enriches statement.get outgoing and incoming edges with readable peer labels", async ({
  upsert,
  link,
  get,
}) => {
  const from = await upsert("from-stmt");
  const to = await upsert("to-stmt");
  await link(from.id, to.id, "grounded-in");
  const fromDetail = await get(from.id);
  const toDetail = await get(to.id);
  assert.equal((fromDetail.outgoing[0] as { label?: string } | undefined)?.label, "to-stmt");
  assert.equal((toDetail.incoming[0] as { label?: string } | undefined)?.label, "from-stmt");
});
