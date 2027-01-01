import { z } from "zod";
import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import {
  eventsCatalogOperation,
  eventsListOperation,
  eventsTraceOperation,
  graphOperation,
  graphOperationsClient,
  type ApplyInput,
  type EventsListInput,
  type EventsListResult,
} from "../../packages/contracts/graph/src/operations.ts";
import type { OperationContext } from "../../packages/contracts/operations/src/index.ts";
import { createContractValidator } from "../../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { eventLog, type EventLogEntry } from "../../packages/contracts/event-log/src/index.ts";
import { operationReceipts } from "../../packages/contracts/operation-receipt/src/index.ts";
import { createPostgresOperationReceipts } from "../../plugins/storage/operation-receipts/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import {
  graph,
  graphStorage,
  GRAPH_EVENTS,
  type GraphStorage,
  type Scope,
} from "../../packages/contracts/graph/src/index.ts";
import { operations, operationRegistry } from "../../packages/contracts/operations/src/index.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createEventLog } from "../../plugins/storage/postgres/src/event-log.ts";
import { createMemoryGraphStorage } from "../../plugins/storage/graph-memory/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../../plugins/data/graph-operations/src/index.ts";
import { createOperations } from "../../plugins/platform/operations/src/index.ts";
import { buildReceipt } from "../../packages/operation-scope/src/index.ts";
import { PG_URL, gate, withStorage } from "./pg-helpers.ts";

const resolveScope = (ctx: Pick<OperationContext, "workspaceId" | "principal" | "revision" | "audit">) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
  ...(ctx.audit && { audit: ctx.audit }),
});

const grants = {
  postgres: { read: [], provide: [storage] },
  "graph-storage-postgres": {
    read: [storage],
    provide: [graphStorage],
  },
  "system.graph": {
    read: [graphStorage],
    provide: [{ ...graph, extensions: GRAPH_EVENTS }],
  },
  "graph-operations": { read: [graph], provide: [graphOperations] },
  "events-operations": {
    read: [graph, operationRegistry],
    provide: [],
    observeLogs: true,
  },
  operations: {
    read: [graphOperations],
    provide: [operations, operationRegistry],
  },
};
const receipts = createPostgresOperationReceipts();
const auditGrants = {
  ...grants,
  postgres: { read: [], provide: [storage, eventLog] },
  "operation-receipts-postgres": { read: [eventLog], provide: receipts.manifest.provides },
  operations: { ...grants.operations, read: [graphOperations, operationReceipts] },
};
const customEvent = {
  topic: "fixture.changed",
  owner: "fixture",
  locales: { en: { title: "Fixture changed" }, ru: { title: "Данные изменились", description: "Тест" } },
  triggerable: true,
  eventVersion: "1.0.0",
  payloadSchema: { type: "object", additionalProperties: false, properties: {} },
};

function eventOps(catalog: boolean) {
  return createGraphOperations({
    resolveScope,
    onAccessChange: () => () => {},
    mode: "events",
    ...(catalog && { eventCatalog: () => [customEvent] }),
  });
}

function createPgEventsKernel(workspaceId: string, auditReads = false, catalog = false) {
  let canReadTrace = false;
  let ws = workspaceId;
  const signal = new AbortController().signal;
  const host = {
    setWorkspace: (next: string) => void (ws = next),
    allowTraceRead: (allow: boolean) => void (canReadTrace = allow),
    current: () => ({
      principal: { id: "pg-alice" },
      via: "web" as const,
      workspaceId: ws,
      revision: "1",
      permissions: ["graph.read", "graph.apply", ...(canReadTrace ? ["events.audit.read"] : [])],
      opaque: undefined,
      signal,
    }),
    subscribe: () => () => {},
  };
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL, eventLog: auditReads }),
      ...(auditReads ? [receipts] : []),
      createPostgresGraphStorage(),
      createGraph(),
      createGraphOperations({ resolveScope, onAccessChange: () => () => {} }),
      eventOps(catalog),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
        allowRegistration: true,
        ...(auditReads && { receiptSinkToken: operationReceipts }),
      }),
    ],
    grants: auditReads ? auditGrants : grants,
  });
  return { kernel, host };
}

const nodeSupport = (id: string, entityType: string, title: string, version: number, validFrom: string) => ({
  kind: "support" as const,
  value: { id: `node:${id}`, fact: { kind: "node", value: { id, entityType, title, version } }, validFrom },
});

async function expectRollback(k1: ReturnType<typeof createPgEventsKernel>["kernel"], wid: string) {
  await k1.use(storage, async (svc) => {
    const res = await svc.transaction(new AbortController().signal, async (_tx, handle) => {
      await svc.eventLog?.append(handle, [
        {
          id: "rolled-back-1",
          workspaceId: wid,
          topic: "entity.created",
          summary: "Should not persist",
          payload: {},
          occurredAt: "2026-01-01T00:00:02Z",
        },
      ]);
      throw new Error("force rollback");
    });
    assert.equal(res.outcome, "rolled_back");
  });
}

async function writeAndRollback(wid: string, otherWid: string) {
  const { kernel: k1, host } = createPgEventsKernel(wid);
  await k1.start();
  try {
    const apply = (input: ApplyInput) => k1.use(operations, (ops) => graphOperation.apply.call(ops, input));
    const c1 = nodeSupport("pg-t1", "task", "PG Task 1", 2, "2026-01-01T00:00:00Z");
    const c2 = nodeSupport("pg-a1", "adr", "100% PG_ADR", 1, "2026-01-01T00:00:01Z");
    assert.equal((await apply({ requestId: "pg-req-1", changes: [c1] })).outcome, "committed");
    assert.equal((await apply({ requestId: "pg-req-1", changes: [c1] })).outcome, "committed");
    assert.equal((await apply({ requestId: "pg-req-2", changes: [c2] })).outcome, "committed");
    const updated = await k1.use(graph, (g) =>
      g.apply(
        {
          graphId: wid,
          subject: "pg-alice",
          revision: "1",
          audit: { ...INIT_USER_AUDIT, actor: { kind: "user", id: "pg-alice", name: "pg-alice" } },
        },
        "pg-req-3",
        [{ kind: "node", value: { id: "pg-t1", entityType: "task", title: "PG Task 1 Updated" } }],
        new AbortController().signal,
      ),
    );
    assert.equal(updated.outcome, "committed");
    host.setWorkspace(otherWid);
    await apply({
      requestId: "pg-other-1",
      changes: [nodeSupport("pg-o1", "task", "Other WS Event", 1, "2026-01-01T00:00:02Z")],
    });
    host.setWorkspace(wid);
    await expectRollback(k1, wid);
  } finally {
    await k1.stop();
  }
}

type ListEvents = (input: EventsListInput) => Promise<EventsListResult>;

async function assertRejectedReadIsAudited(list: ListEvents) {
  await assert.rejects(list({ afterSnapshot: "not-a-snapshot" }));
  const afterError = await list({ category: "errors" });
  assert.ok(
    afterError.items.some(
      ({ topic, summary }) =>
        topic === "operation.receipt" &&
        typeof summary === "string" &&
        summary.startsWith(`${eventsListOperation.name} (`),
    ),
  );
}

void test("typed catalog retains localized titles, triggerability, and event payload declarations", async () => {
  const { kernel } = createPgEventsKernel(crypto.randomUUID(), false, true);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      assert.deepEqual(await eventsCatalogOperation.call(ops, {}), { items: [customEvent] });
      await assert.rejects(ops.invoke(eventsCatalogOperation.name, { topic: customEvent.topic }), /Invalid input/);
    });
  } finally {
    await kernel.stop();
  }
});

void test("typed trace reads a PostgreSQL receipt only with audit permission in its workspace", async () => {
  const workspaceId = crypto.randomUUID();
  const { kernel, host } = createPgEventsKernel(workspaceId, true);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await assert.rejects(eventsListOperation.call(ops, { limit: 0 }), /Invalid input/);
      const page = await eventsListOperation.call(ops, { category: "errors" });
      const receipt = page.items.find(({ topic }) => topic === "operation.receipt");
      assert.ok(receipt);
      const trace = () => eventsTraceOperation.call(ops, { eventId: receipt.id });
      const empty = { complete: false, spans: [] };
      assert.deepEqual(await trace(), empty);
      host.allowTraceRead(true);
      const result = await trace();
      assert.ok(result.spans.some(({ parentSpanId, status }) => !parentSpanId && status === "error"));
      host.setWorkspace(crypto.randomUUID());
      assert.deepEqual(await trace(), empty);
    });
  } finally {
    await kernel.stop();
  }
});

void test("event feed reads do not append receipts or retrigger the journal listener", async () => {
  const workspaceId = crypto.randomUUID();
  const { kernel } = createPgEventsKernel(workspaceId, true);
  const list: ListEvents = (input) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input));
  const apply = (input: ApplyInput) => kernel.use(operations, (ops) => graphOperation.apply.call(ops, input));
  await kernel.start();
  try {
    const appended: string[] = [];
    const count = () => appended.length;
    const unsubscribe = await kernel.use(eventLog, (log) =>
      log.subscribe((entries) => {
        for (const entry of entries) if (entry.workspaceId === workspaceId) appended.push(entry.id);
        return Promise.resolve();
      }),
    );
    try {
      const initial = await list({});
      assert.deepEqual(initial.items, []);
      assert.equal(count(), 0, "initial read must not trigger a live refresh");
      const written = await apply({
        requestId: "live-change",
        changes: [nodeSupport("live-node", "task", "Live change", 1, "2026-01-01T00:00:00Z")],
      });
      assert.equal(written.outcome, "committed");
      assert.ok(count() > 0, "a real entity change must notify the journal listener");
      const afterWrite = count();
      const refreshed = await list({});
      assert.ok(refreshed.items.some(({ topic, entityId }) => topic === "entity.created" && entityId === "live-node"));
      assert.equal(count(), afterWrite, "live refresh must not retrigger itself");
      await assertRejectedReadIsAudited(list);
    } finally {
      unsubscribe();
    }
  } finally {
    await kernel.stop();
  }
});

async function assertFiltersAndIsolation(
  list: ListEvents,
  host: ReturnType<typeof createPgEventsKernel>["host"],
  otherWid: string,
) {
  const byTopic = await list({ topic: "entity.updated" });
  assert.equal(byTopic.items.length, 1);
  assert.equal(byTopic.items[0]?.summary, "PG Task 1 Updated");
  const byType = await list({ entityType: "adr", entityId: "pg-a1" });
  assert.equal(byType.items.length, 1);
  const literalPct = await list({ search: "100% PG_ADR" });
  assert.equal(literalPct.items.length, 1);
  assert.equal(literalPct.items[0]?.entityId, "pg-a1");
  const pctOnly = await list({ search: "%" });
  assert.equal(pctOnly.items.length, 1);
  const rolledBack = await list({ search: "Should not persist" });
  assert.equal(rolledBack.items.length, 0);
  await assert.rejects(() => list({ cursor: "99999999999999999999999999" }));
  await assert.rejects(() => list({ afterSnapshot: "not-a-snapshot" }));
  host.setWorkspace(otherWid);
  const other = await list({});
  assert.equal(other.items.length, 1);
  assert.equal(other.items[0]?.summary, "Other WS Event");
}

void test("typed graph apply preserves PostgreSQL rollback details", async () => {
  const { kernel } = createPgEventsKernel(crypto.randomUUID());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const client = graphOperationsClient(ops);
      const row = {
        id: "node:unverified",
        fact: { kind: "node", value: { id: "unverified", entityType: "task", title: "Fixture", fillMode: "agent" } },
        validFrom: "2026-01-01T00:00:00Z",
      };
      const input = { requestId: "typed-rollback", changes: [{ kind: "support" as const, value: row }] };
      const result = await client.apply(input);
      assert.equal(result.outcome, "rolled_back");
      assert.match(JSON.stringify(result.gaps), /unverified_evidence/);
      assert.deepEqual((await client.read({ ids: [row.id] })).items, []);
    });
  } finally {
    await kernel.stop();
  }
});

void test("PostgreSQL event log persists, classifies, rolls back, escapes LIKE, filters, paginates, and isolates", async () => {
  const suffix = `${String(Date.now())}_${Math.random().toString(36).slice(2, 8)}`;
  const [wid, otherWid] = [`pg_events_${suffix}`, `pg_events_other_${suffix}`];
  await writeAndRollback(wid, otherWid);
  const { kernel: k2, host } = createPgEventsKernel(wid);
  await k2.start();
  try {
    const list: ListEvents = (input) => k2.use(operations, (ops) => eventsListOperation.call(ops, input));
    const page1 = await list({ limit: 2 });
    assert.equal(page1.items.length, 2);
    const [first, second] = page1.items;
    assert.ok(first && second);
    assert.equal(first.topic, "entity.updated");
    assert.deepEqual(first["audit"], { actor: { kind: "user", id: "pg-alice", name: "pg-alice" }, via: "web" });
    assert.equal(second.summary, "100% PG_ADR");
    assert.ok(page1.cursor);
    const page2 = await list({ limit: 5, cursor: page1.cursor });
    assert.equal(page2.items.length, 1);
    const [oldest] = page2.items;
    assert.ok(oldest);
    assert.equal(oldest.topic, "entity.created");
    assert.equal(oldest.summary, "PG Task 1");
    assert.equal(page2.cursor, undefined);
    await assertFiltersAndIsolation(list, host, otherWid);
  } finally {
    await k2.stop();
  }
});

void test("PostgreSQL snapshot boundary returns late commits below newer pages", async () => {
  await withStorage("pg-event-snapshot", 2, async (svc) => {
    const log = svc.eventLog;
    assert.ok(log);
    await log.initialize();
    const workspaceId = `snapshot-${crypto.randomUUID()}`;
    const entry = (id: string) => ({
      id,
      workspaceId,
      topic: "entity.updated",
      payload: {},
      occurredAt: "2026-01-01T00:00:00Z",
    });
    const [inserted, release] = [gate(), gate()];
    const late = svc.transaction(new AbortController().signal, async (_tx, handle) => {
      await log.append(handle, [entry("late")]);
      inserted.resolve();
      await release.promise;
    });
    await inserted.promise;
    for (const id of ["new-1", "new-2", "new-3"]) await log.append(undefined, [entry(id)]);
    const page = await log.list({ workspaceId, limit: 1 });
    assert.ok(page.snapshot);
    assert.equal(page.items[0]?.id, "new-3");
    release.resolve();
    assert.equal((await late).outcome, "committed");
    const after = await log.list({ workspaceId, limit: 1, afterSnapshot: page.snapshot });
    assert.deepEqual(
      after.items.map((item) => item.id),
      ["late"],
    );
  });
});

type LegacyPos = { ctid: string; relfilenode: string };
async function setupLegacySchema(schema: string, sig: AbortSignal): Promise<LegacyPos> {
  let before: LegacyPos = { ctid: "", relfilenode: "" };
  await withStorage("pg-event-upgrade-setup", 1, async (svc) => {
    const res = await svc.transaction(sig, async (tx) => {
      const ddl = [
        `CREATE SCHEMA ${schema}`,
        `CREATE TABLE ${schema}.madarch_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
        `INSERT INTO ${schema}.madarch_migrations (id, checksum) VALUES ('storage.events.1','storage.events.1'),('storage.events.2','storage.events.2'),('storage.events.3','storage.events.3')`,
        `CREATE TABLE ${schema}.madarch_events (seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, id text NOT NULL, workspace_id text NOT NULL, topic text NOT NULL, entity_type text, entity_id text, actor text, summary text, payload jsonb NOT NULL DEFAULT '{}'::jsonb, occurred_at timestamptz NOT NULL DEFAULT now(), audit jsonb, UNIQUE (workspace_id, id))`,
        `INSERT INTO ${schema}.madarch_events (id, workspace_id, topic, payload, occurred_at) VALUES ('historical', 'upgrade-ws', 'entity.updated', '{}'::jsonb, '2026-01-01T00:00:00Z')`,
        `INSERT INTO ${schema}.madarch_events (id, workspace_id, topic, entity_type, payload, audit) VALUES
          ('defaults', 'legacy-init', 'operation.receipt', NULL,
            '{"operation":"data-query.ensure-defaults","mode":"write"}', NULL),
          ('nested-view', 'legacy-init', 'entity.created', 'saved-view',
            '{}', '{"via":"system","causedBy":{"eventId":"defaults"}}'),
          ('qdef-00000000-0000-4000-8000-000000000000:table:0', 'legacy-init', 'entity.created', 'data-query',
            '{}', '{"via":"system"}'),
          ('ordinary-view', 'legacy-init', 'entity.updated', 'saved-view', '{}', '{"via":"system"}'),
          ('other-workspace-view', 'legacy-other', 'entity.created', 'saved-view',
            '{}', '{"via":"system","causedBy":{"eventId":"defaults"}}')`,
      ];
      for (const sql of ddl) await tx.query(sql);
      const rows = await tx.query(
        `SELECT ctid::text AS ctid, (SELECT relfilenode::text FROM pg_class WHERE oid = '${schema}.madarch_events'::regclass) AS relfilenode FROM ${schema}.madarch_events WHERE id = 'historical'`,
      );
      return rows.rows[0] as LegacyPos;
    });
    if (res.outcome !== "committed") assert.fail("legacy setup did not commit");
    before = res.value;
  });
  return before;
}
async function legacyPosition(
  svc: Storage,
  schema: string,
  sig: AbortSignal,
): Promise<LegacyPos & { xid: string | null }> {
  const res = await svc.transaction(sig, async (tx) => {
    const rows = await tx.query(
      `SELECT ctid::text AS ctid, created_xid::text AS xid, (SELECT relfilenode::text FROM pg_class WHERE oid = '${schema}.madarch_events'::regclass) AS relfilenode FROM ${schema}.madarch_events WHERE id = 'historical'`,
    );
    return rows.rows[0] as LegacyPos & { xid: string | null };
  });
  if (res.outcome !== "committed") assert.fail("legacy position query did not commit");
  return res.value;
}
async function assertLegacyInitialization(log: NonNullable<Storage["eventLog"]>) {
  const technical = await log.list({ workspaceId: "legacy-init", category: "technical", limit: 10 });
  assert.deepEqual(technical.items.map(({ id }) => id).sort(), [
    "defaults",
    "nested-view",
    "qdef-00000000-0000-4000-8000-000000000000:table:0",
  ]);
  assert.ok(technical.items.every(({ purpose }) => purpose === "system-initialization"));
  const changes = await log.list({ workspaceId: "legacy-init", category: "changes", limit: 10 });
  assert.deepEqual(
    changes.items.map(({ id }) => id),
    ["ordinary-view"],
  );
  const other = await log.list({ workspaceId: "legacy-other", category: "changes", limit: 10 });
  assert.deepEqual(
    other.items.map(({ id }) => id),
    ["other-workspace-view"],
  );
}
async function verifyLegacyUpgrade(url: string, schema: string, before: LegacyPos, sig: AbortSignal) {
  await withStorage(
    "pg-event-upgrade",
    1,
    async (svc) => {
      const log = svc.eventLog;
      assert.ok(log);
      assert.deepEqual(await legacyPosition(svc, schema, sig), { ...before, xid: null });
      await log.append(undefined, [
        {
          id: "fresh",
          workspaceId: "upgrade-ws",
          topic: "entity.updated",
          payload: {},
          occurredAt: "2026-01-01T00:00:01Z",
        },
      ]);
      const page = await log.list({ workspaceId: "upgrade-ws", limit: 5 });
      assert.deepEqual(page.items.map((item) => item.id).sort(), ["fresh", "historical"]);
      await assertLegacyInitialization(log);
      const res = await svc.transaction(sig, async (tx) => {
        const rows = await tx.query(
          `SELECT created_xid IS NOT NULL AS present FROM ${schema}.madarch_events WHERE id = 'fresh'`,
        );
        return rows.rows[0]?.present;
      });
      if (res.outcome !== "committed") assert.fail("fresh row query did not commit");
      assert.equal(res.value, true);
    },
    url,
  );
}
void test("PostgreSQL upgrade preserves snapshot history and classifies identifiable legacy initialization", async () => {
  const schema = `snap_upgrade_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
  const sig = new AbortController().signal;
  const before = await setupLegacySchema(schema, sig);
  const url = new URL(PG_URL);
  url.searchParams.set("options", `-c search_path=${schema}`);
  await verifyLegacyUpgrade(url.toString(), schema, before, sig);
  await withStorage("pg-event-upgrade-cleanup", 1, async (svc) => {
    const res = await svc.transaction(sig, async (tx) => void (await tx.query(`DROP SCHEMA ${schema} CASCADE`)));
    if (res.outcome !== "committed") assert.fail("schema cleanup did not commit");
  });
});

void test("PostgreSQL event pagination keeps the exact bigint cursor above Number.MAX_SAFE_INTEGER", async () => {
  await withStorage("pg-event-cursor", 1, async (svc) => {
    const log = svc.eventLog;
    assert.ok(log);
    await log.initialize();
    const workspaceId = `bigint-${crypto.randomUUID()}`;
    const result = await svc.transaction(new AbortController().signal, (tx) =>
      tx.query(
        "INSERT INTO madarch_events(seq, id, workspace_id, topic) OVERRIDING SYSTEM VALUE VALUES (9007199254740993, 'newest', $1, 'event'), (9007199254740992, 'previous', $1, 'event')",
        [workspaceId],
      ),
    );
    assert.equal(result.outcome, "committed");
    const first = await log.list({ workspaceId, limit: 1 });
    assert.equal(first.items[0]?.id, "newest");
    assert.ok(first.cursor);
    assert.equal(first.cursor, "9007199254740993");
    const second = await log.list({ workspaceId, limit: 1, cursor: first.cursor });
    assert.deepEqual(
      second.items.map((item) => item.id),
      ["previous"],
    );
  });
});

async function seedFilterHistory(kernel: ReturnType<typeof createPgEventsKernel>["kernel"], workspaceId: string) {
  const occurredAt = "2026-01-02T01:00:00Z";
  const event = (id: string, payload: object, topic = "operation.receipt") => ({
    id,
    workspaceId,
    topic,
    payload,
    occurredAt,
  });
  const progress = (id: string, producerId: string, processed: number) => ({
    ...event(id, { runId: "fill-one", producerId, processed, total: 100 }, "fill.chunk.completed"),
    entityId: "fill-one",
  });
  const actor = { kind: "user" as const, id: "alice", name: "Alice Example" };
  await kernel.use(storage, async (svc) => {
    await svc.eventLog?.append(undefined, [
      {
        ...event("event-old", {}, "entity.updated"),
        summary: "Older 100% match",
        entityType: "person",
        entityId: "ada",
        audit: { actor, via: "web", effectivePrincipal: { id: "alice", revision: "1", scope: { permissions: [] } } },
      },
      event("error", { mode: "read", operation: "workspace.current", outcome: "failed" }),
      event("aborted", { mode: "read", operation: "events.list", outcome: "aborted", response: { kind: "aborted" } }),
      progress("chunk-a1", "a", 10),
      progress("chunk-a2", "a", 30),
      progress("chunk-b", "b", 80),
      ...Array.from({ length: 60 }, (_, index) =>
        event(`read-${String(index)}`, { mode: "read", operation: "workspace.current", outcome: "committed" }),
      ),
    ]);
  });
  return occurredAt;
}

type ListedEvents = EventsListResult;
async function checkFieldFilters(list: (input: EventsListInput) => Promise<ListedEvents>, occurredAt: string) {
  assert.deepEqual(
    (
      await list({
        topic: "entity.updated",
        entityType: "person",
        entityId: "ada",
        actor: "alice",
        via: "web",
        outcome: "success",
        since: occurredAt,
        until: occurredAt,
        search: "100%",
      })
    ).items.map(({ id }) => id),
    ["event-old"],
  );
  assert.equal((await list({ until: "2026-01-02T00:00:00Z" })).items.length, 0);
  assert.deepEqual(
    (await list({ runId: "fill-one", outcome: "running" })).items.map(({ id }) => id),
    ["chunk-b"],
  );
}

void test("events.list filters the full history and pages one fill progress row per run", async () => {
  const workspaceId = `event-filters-${crypto.randomUUID()}`;
  const { kernel } = createPgEventsKernel(workspaceId);
  await kernel.start();
  try {
    const occurredAt = await seedFilterHistory(kernel, workspaceId);
    const list = (input: EventsListInput) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input));
    const p1 = await list({ limit: 1 });
    assert.deepEqual(
      p1.items.map(({ id }) => id),
      ["chunk-b"],
    );
    assert.deepEqual(p1.items[0]?.progress, { runId: "fill-one", processed: 110, total: 200 });
    assert.ok(p1.cursor);
    assert.deepEqual(
      (await list({ cursor: p1.cursor })).items.map(({ id }) => id),
      ["event-old"],
    );
    assert.deepEqual(
      (await list({ category: "errors", outcome: "error" })).items.map(({ id }) => id),
      ["error"],
    );
    assert.equal((await list({ category: "technical", limit: 200 })).items.length, 65);
    assert.equal((await list({ category: "all", limit: 200 })).items.length, 66);
    assert.ok((await list({ category: "all", limit: 200 })).items.some(({ id }) => id === "aborted"));
    assert.equal((await list({ id: "read-59" })).items[0]?.id, "read-59");
    await checkFieldFilters(list, occurredAt);
  } finally {
    await kernel.stop();
  }
});

async function seedCompletedFill(kernel: ReturnType<typeof createPgEventsKernel>["kernel"], workspaceId: string) {
  const actor = { kind: "user" as const, id: "alice", name: "Alice" };
  const audit = {
    actor,
    via: "web" as const,
    effectivePrincipal: { id: "alice", revision: "1", scope: { permissions: [] } },
  };
  const legacyChunk = (id: string, processed: number, producerId?: string) => ({
    id,
    workspaceId,
    topic: "fill.chunk.completed",
    entityId: "fill-two",
    occurredAt: "2026-01-02T01:00:00Z",
    payload: { runId: "fill-two", processed, total: 30, producerId },
    audit: { ...audit, causedBy: { eventId: "receipt", actor, via: audit.via } },
  });
  await kernel.use(storage, (svc) =>
    svc.eventLog?.append(undefined, [
      {
        id: "chunk",
        workspaceId,
        topic: "fill.chunk.completed",
        entityId: "fill-two",
        occurredAt: "2026-01-02T01:00:00Z",
        payload: { producerId: "a", runId: "fill-two", processed: 70, total: 100 },
        audit: { ...audit, causedBy: { eventId: "receipt", actor, via: audit.via } },
      },
      legacyChunk("old-snapshot", 10),
      legacyChunk("new-snapshot", 20, ""),
      {
        id: "receipt",
        workspaceId,
        topic: "operation.receipt",
        occurredAt: "2026-01-02T01:01:00Z",
        payload: { operation: "fill.run", mode: "write", outcome: "committed" },
        audit,
      },
    ]),
  );
}

void test("a completed fill receipt carries progress and replaces its chunk row in the default feed", async () => {
  const workspaceId = `event-fill-cause-${crypto.randomUUID()}`;
  const { kernel } = createPgEventsKernel(workspaceId);
  await kernel.start();
  try {
    await seedCompletedFill(kernel, workspaceId);
    const page = await kernel.use(operations, (ops) =>
      eventsListOperation.call(ops, { runId: "fill-two", outcome: "success" }),
    );
    assert.deepEqual(
      page.items.map(({ id, progress }) => ({ id, progress })),
      [{ id: "receipt", progress: { runId: "fill-two", processed: 90, total: 130 } }],
    );
    const current = await kernel.use(operations, (ops) => eventsListOperation.call(ops, {}));
    assert.deepEqual(
      current.items.map(({ id }) => id),
      ["receipt"],
    );
  } finally {
    await kernel.stop();
  }
});

void test("operation receipt with U+0000 in response body persists cleanly to PostgreSQL jsonb", async () => {
  const workspaceId = `event-nul-${crypto.randomUUID()}`;
  const built = await buildReceipt(
    {
      id: "receipt-nul",
      workspaceId,
      operation: "workspace.current",
      mode: "read",
      outcome: "committed",
      safeArgs: null,
      response: { kind: "object" },
    },
    { text: "a\0b", "k\0": "v\0", nestedJson: '{"x":"p\\u0000q"}' },
  );
  await withStorage("event-nul-test", 2, async (svc) => {
    await svc.eventLog?.append(undefined, [
      {
        id: built.id,
        workspaceId,
        topic: "operation.receipt",
        occurredAt: "2026-01-02T01:02:00Z",
        payload: {
          operation: built.operation,
          mode: built.mode,
          outcome: built.outcome,
          response: built.response,
          resultDigest: built.resultDigest,
        },
      },
    ]);
    const list = await svc.eventLog?.list({ workspaceId, id: built.id, limit: 1 });
    assert.equal(list?.items.length, 1);
    const payload = z.object({ response: z.object({ body: graphRow }).optional() }).parse(list.items[0]?.payload);
    assert.deepEqual(payload.response?.body, {
      text: "a\\u0000b",
      "k\\u0000": "v\\u0000",
      nestedJson: '{"x":"p\\\\u0000q"}',
    });
  });
});

function receiptFilterEntries(workspaceId: string) {
  const sysActor = { kind: "system" as const, id: "system", name: "System" };
  const sysAudit = {
    actor: sysActor,
    effectivePrincipal: { id: "system", revision: "1", scope: { permissions: [] } },
  };
  const userAudit = {
    actor: { kind: "user" as const, id: "u1", name: "Alice" },
    via: "web" as const,
    effectivePrincipal: { id: "u1", revision: "1", scope: { permissions: [] } },
  };
  const mk = (
    id: string,
    mode: string,
    outcome: string,
    at: string,
    audit: {
      actor: { kind: "system" | "user"; id: string; name: string };
      via: "web" | "system";
      effectivePrincipal: typeof sysAudit.effectivePrincipal;
    },
  ) => ({
    id,
    workspaceId,
    topic: "operation.receipt",
    occurredAt: at,
    payload: { operation: "task.update", mode, outcome },
    audit,
  });
  return [
    mk("read-denied", "read", "denied", "2026-01-03T01:00:00Z", { ...sysAudit, via: "web" }),
    mk("system-write-failed", "write", "failed", "2026-01-03T01:01:00Z", { ...sysAudit, via: "system" }),
    mk("system-write-ok", "write", "committed", "2026-01-03T01:02:00Z", { ...sysAudit, via: "system" }),
    mk("user-write-ok", "write", "committed", "2026-01-03T01:03:00Z", userAudit),
    ...graphWriteReceipts(workspaceId, userAudit),
  ];
}

function graphWriteReceipts(workspaceId: string, audit: NonNullable<EventLogEntry["audit"]>): EventLogEntry[] {
  const common = { workspaceId, topic: "operation.receipt", audit };
  return [
    {
      ...common,
      id: "graph-write-ok",
      occurredAt: "2026-01-03T01:04:00Z",
      payload: { operation: "graph.write", mode: "write", outcome: "committed", durationMs: 15 },
    },
    {
      ...common,
      id: "graph-write-old",
      occurredAt: "2026-01-03T01:05:00Z",
      summary: "graph.write (failed)",
      payload: null,
    },
  ];
}

async function checkReceiptFilterResults(list: ListEvents): Promise<void> {
  const first = await list({ category: "changes", limit: 1 });
  assert.equal(first.total, 2);
  assert.ok(first.cursor);
  assert.deepEqual(
    first.items.map(({ id }) => id),
    ["user-write-ok"],
  );
  const all = await list({ category: "changes", limit: 10 });
  assert.equal(all.total, 2);
  assert.deepEqual(
    all.items.map(({ id }) => id),
    ["user-write-ok", "system-write-failed"],
  );
  const page2 = await list({ category: "changes", limit: 1, cursor: first.cursor });
  assert.equal(page2.total, undefined);
  assert.deepEqual(
    page2.items.map(({ id }) => id),
    ["system-write-failed"],
  );
  const errors = await list({ category: "errors", limit: 10 });
  assert.deepEqual(
    errors.items.map(({ id }) => id),
    ["graph-write-old", "system-write-failed", "read-denied"],
  );
  const technical = await list({ category: "technical", limit: 10 });
  assert.deepEqual(
    technical.items.map(({ id }) => id),
    ["graph-write-old", "graph-write-ok", "system-write-ok", "system-write-failed", "read-denied"],
  );
}

void test("changes feed excludes rejected read receipts but keeps rejected system write receipts and total", async () => {
  const workspaceId = `event-receipt-filter-${crypto.randomUUID()}`;
  const { kernel } = createPgEventsKernel(workspaceId);
  await kernel.start();
  try {
    await kernel.use(storage, (svc) => svc.eventLog?.append(undefined, receiptFilterEntries(workspaceId)));
    await checkReceiptFilterResults((input) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input)));
  } finally {
    await kernel.stop();
  }
});

const INIT_SYS_AUDIT = {
  actor: { kind: "system" as const, id: "local", name: "System" },
  via: "system" as const,
  effectivePrincipal: { id: "local", revision: "1", scope: { permissions: [] } },
};
const INIT_USER_AUDIT = {
  actor: { kind: "user" as const, id: "u1", name: "Alice" },
  via: "web" as const,
  effectivePrincipal: { id: "u1", revision: "1", scope: { permissions: [] } },
};
function makeInitEntry(
  workspaceId: string,
  id: string,
  topic: string,
  occurredAt: string,
  audit: typeof INIT_SYS_AUDIT | typeof INIT_USER_AUDIT | undefined,
  extra: Partial<EventLogEntry>,
): EventLogEntry {
  return { id, workspaceId, topic, payload: {}, occurredAt, ...(audit ? { audit } : {}), ...extra };
}
const INIT_FIXTURES: ReadonlyArray<
  readonly [string, string, string, typeof INIT_SYS_AUDIT | typeof INIT_USER_AUDIT | undefined, Partial<EventLogEntry>]
> = [
  [
    "dq-sys",
    "entity.updated",
    "2027-01-01T10:00:00Z",
    INIT_SYS_AUDIT,
    { purpose: "system-initialization", entityType: "data-query", entityId: "qdef-1", summary: "Tables" },
  ],
  [
    "sv-sys",
    "entity.created",
    "2027-01-01T10:00:01Z",
    INIT_SYS_AUDIT,
    { purpose: "system-initialization", entityType: "saved-view", entityId: "sv-1", summary: "Tables" },
  ],
  [
    "op-dq-web",
    "operation.receipt",
    "2027-01-01T10:00:02Z",
    INIT_USER_AUDIT,
    {
      purpose: "system-initialization",
      summary: "data-query.ensure-defaults (committed)",
      payload: { operation: "data-query.ensure-defaults", mode: "write", outcome: "committed" },
    },
  ],
  [
    "op-dq-err",
    "operation.receipt",
    "2027-01-01T10:00:03Z",
    INIT_SYS_AUDIT,
    {
      purpose: "system-initialization",
      summary: "data-query.ensure-defaults (failed)",
      payload: { operation: "data-query.ensure-defaults", mode: "write", outcome: "failed" },
    },
  ],
  [
    "sv-user",
    "entity.updated",
    "2027-01-01T10:00:04Z",
    INIT_USER_AUDIT,
    { entityType: "saved-view", entityId: "sv-u1", summary: "My view" },
  ],
  [
    "table-user",
    "entity.updated",
    "2027-01-01T10:00:05Z",
    INIT_USER_AUDIT,
    { entityType: "table", entityId: "tbl-1", summary: "users" },
  ],
  [
    "op-no-type",
    "operation.receipt",
    "2027-01-01T10:00:06Z",
    INIT_USER_AUDIT,
    {
      summary: "task.update (committed)",
      payload: { operation: "task.update", mode: "write", outcome: "committed" },
    },
  ],
  [
    "sv-system-edit",
    "entity.updated",
    "2027-01-01T10:00:08Z",
    INIT_SYS_AUDIT,
    { entityType: "saved-view", entityId: "sv-edited", summary: "Edited by a system operation" },
  ],
  [
    "rule-init",
    "entity.created",
    "2027-01-01T10:00:09Z",
    INIT_SYS_AUDIT,
    { purpose: "system-initialization", entityType: "automation.rule", entityId: "rule", summary: "Default rule" },
  ],
  [
    "sv-no-via",
    "entity.updated",
    "2027-01-01T10:00:07Z",
    undefined,
    { entityType: "saved-view", entityId: "sv-hist", summary: "Historical view" },
  ],
];
function systemInitFilterEntries(workspaceId: string): EventLogEntry[] {
  return INIT_FIXTURES.map(([id, topic, at, audit, extra]) => makeInitEntry(workspaceId, id, topic, at, audit, extra));
}

void test("changes feed classifies system init data-query, saved-view, and ensure-defaults receipts as technical", async () => {
  const workspaceId = `event-system-init-${crypto.randomUUID()}`;
  const { kernel } = createPgEventsKernel(workspaceId);
  await kernel.start();
  try {
    await kernel.use(storage, (svc) => svc.eventLog?.append(undefined, systemInitFilterEntries(workspaceId)));
    const list: ListEvents = (input) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input));
    const changes = await list({ category: "changes", limit: 20 });
    assert.deepEqual(
      changes.items.map(({ id }) => id),
      ["sv-no-via", "sv-system-edit", "op-no-type", "table-user", "sv-user", "op-dq-err"],
    );
    const technical = await list({ category: "technical", limit: 20 });
    assert.deepEqual(
      technical.items.map(({ id }) => id),
      ["rule-init", "op-dq-err", "op-dq-web", "sv-sys", "dq-sys"],
    );
    assert.ok(technical.items.every((item) => item["purpose"] === "system-initialization"));
    const errors = await list({ category: "errors", limit: 20 });
    assert.deepEqual(
      errors.items.map(({ id }) => id),
      ["op-dq-err"],
    );
  } finally {
    await kernel.stop();
  }
});

void test("events.list returns boolean and numeric field changes written through the PostgreSQL graph", async () => {
  const workspaceId = `event-field-diff-${crypto.randomUUID()}`;
  const { kernel } = createPgEventsKernel(workspaceId);
  await kernel.start();
  try {
    const scope = { graphId: workspaceId, subject: "pg-alice", revision: "1", audit: INIT_USER_AUDIT };
    const signal = new AbortController().signal;
    const initial = { id: "view", entityType: "saved-view", title: "View", version: 1, isDefault: false, order: 1 };
    await kernel.use(graph, async (g) => {
      const created = await g.apply(scope, "create-view", [{ kind: "node", value: initial }], signal);
      assert.equal(created.outcome, "committed", JSON.stringify(created));
      const updated = { ...initial, isDefault: true, order: 2 };
      const changed = await g.apply(scope, "update-view", [{ kind: "node", value: updated }], signal);
      assert.equal(changed.outcome, "committed", JSON.stringify(changed));
    });
    const result = await kernel.use(operations, (ops) => eventsListOperation.call(ops, { id: "update-view:0" }));
    const [event] = result.items;
    assert.equal(event?.topic, "entity.updated");
    assert.deepEqual(event["payload"], {
      id: "node:view",
      kind: "node",
      entityType: "saved-view",
      version: 1,
      changedFields: ["isDefault", "order"],
    });
  } finally {
    await kernel.stop();
  }
});

async function seedPerfEvents(kernel: ReturnType<typeof createPgEventsKernel>["kernel"], workspaceId: string) {
  await kernel.use(storage, async (svc) => {
    const res = await svc.transaction(new AbortController().signal, (tx) =>
      tx.query(
        `INSERT INTO madarch_events (id, workspace_id, topic, entity_type, entity_id, actor, summary, payload, occurred_at, audit)
         SELECT
           'perf-ev-' || g,
           $1,
           CASE
             WHEN g % 20 = 0 THEN 'operation.receipt'
             WHEN g % 50 = 0 THEN 'fill.chunk.completed'
             WHEN g % 3 = 0 THEN 'entity.updated'
             WHEN g % 7 = 0 THEN 'relation.created'
             ELSE 'entity.created'
           END,
           CASE WHEN g % 50 = 0 THEN NULL WHEN g % 2 = 0 THEN 'component' ELSE 'task' END,
           CASE WHEN g % 50 = 0 THEN 'fill-run-' || (g / 500) ELSE 'ent-' || g END,
           'alice',
           CASE WHEN g % 20 = 0 THEN 'fill.run (committed)' ELSE 'Event summary ' || g END,
           CASE
             WHEN g % 20 = 0 THEN '{"operation":"fill.run","mode":"write","outcome":"committed"}'::jsonb
             WHEN g % 50 = 0 THEN jsonb_build_object('runId', 'fill-run-' || (g / 500), 'producerId', 'p-' || (g % 3), 'processed', g % 100, 'total', 100)
             ELSE jsonb_build_object('title', 'Node ' || g)
           END,
           now() - (12000 - g) * interval '1 second',
           CASE
             WHEN g % 50 = 0 THEN jsonb_build_object('actor', jsonb_build_object('kind', 'user', 'id', 'alice', 'name', 'Alice'), 'via', 'web', 'causedBy', jsonb_build_object('eventId', 'perf-ev-' || (g - 10), 'actor', jsonb_build_object('kind', 'user', 'id', 'alice', 'name', 'Alice'), 'via', 'web'))
             ELSE jsonb_build_object('actor', jsonb_build_object('kind', 'user', 'id', 'alice', 'name', 'Alice'), 'via', 'web')
           END
         FROM generate_series(1, 12000) AS g`,
        [workspaceId],
      ),
    );
    assert.equal(res.outcome, "committed");
    await svc.transaction(new AbortController().signal, (tx) => tx.query("ANALYZE madarch_events", []));
  });
}

void test("events.list responds under 150ms on 12k events with exact total and cursor", async () => {
  const workspaceId = `event-perf-12k-${crypto.randomUUID()}`;
  const { kernel } = createPgEventsKernel(workspaceId);
  await kernel.start();
  try {
    await seedPerfEvents(kernel, workspaceId);
    const invoke = (input: EventsListInput) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input));
    // Warm up query plan cache once.
    const warmup = await invoke({ limit: 50 });
    assert.equal(warmup.items.length, 50);
    const t0 = performance.now();
    const page1 = await invoke({ limit: 50 });
    const elapsedMs = performance.now() - t0;
    assert.equal(page1.items.length, 50);
    assert.ok(page1.cursor);
    assert.equal(typeof page1.total, "number");
    assert.equal(page1.total, 11880);
    assert.ok(elapsedMs < 150, `events.list took ${elapsedMs.toFixed(1)}ms on 12k events (budget: 150ms)`);
    const t1 = performance.now();
    const page2 = await invoke({ limit: 50, cursor: page1.cursor });
    const page2Ms = performance.now() - t1;
    assert.equal(page2.items.length, 50);
    assert.equal(page2.total, undefined);
    assert.ok(page2Ms < 150, `events.list cursor page took ${page2Ms.toFixed(1)}ms (budget: 150ms)`);
  } finally {
    await kernel.stop();
  }
});

function createConcurrentListWrapper(svc: Storage, log: NonNullable<Storage["eventLog"]>, workspaceId: string) {
  let injected = false;
  const wrapped = createEventLog(
    {
      transaction: (sig, work) =>
        svc.transaction(sig, (t, handle) => {
          const proxy = {
            ...t,
            async query(...args: Parameters<typeof t.query>) {
              const [sql] = args;
              const res = await t.query(...args);
              if (!injected && sql.includes("ORDER BY e.seq DESC LIMIT")) {
                injected = true;
                await log.append(undefined, [
                  {
                    id: "concurrent-after-sel",
                    workspaceId,
                    topic: "entity.updated",
                    payload: {},
                    occurredAt: "2026-01-01T00:00:00Z",
                  },
                ]);
              }
              return res;
            },
          };
          return work(proxy, handle);
        }),
    },
    () => {
      throw new Error("unexpected handle resolve");
    },
    () => Promise.resolve(),
  );
  return { wrapped, wasInjected: () => injected };
}

void test("eventLog.list keeps page, total, and snapshot consistent across concurrent inserts", async () => {
  await withStorage("pg-event-concurrent-total", 2, async (svc) => {
    const log = svc.eventLog;
    assert.ok(log);
    await log.initialize();
    const workspaceId = `concurrent-${crypto.randomUUID()}`;
    const entry = (id: string) => ({
      id,
      workspaceId,
      topic: "entity.updated",
      payload: {},
      occurredAt: "2026-01-01T00:00:00Z",
    });
    for (const id of ["e1", "e2", "e3", "e4", "e5"]) await log.append(undefined, [entry(id)]);
    const { wrapped, wasInjected } = createConcurrentListWrapper(svc, log, workspaceId);
    const page1 = await wrapped.list({ workspaceId, limit: 2 });
    assert.equal(wasInjected(), true);
    assert.equal(page1.items.length, 2);
    assert.ok(!page1.items.some((item) => item.id === "concurrent-after-sel"));
    assert.equal(page1.total, 5);
    assert.ok(page1.cursor);
    assert.ok(page1.snapshot);
    const page2 = await log.list({ workspaceId, limit: 2, cursor: page1.cursor });
    assert.equal(page2.total, undefined);
    assert.deepEqual(
      page2.items.map((item) => item.id),
      ["e3", "e2"],
    );
    const delta = await log.list({ workspaceId, limit: 5, afterSnapshot: page1.snapshot });
    assert.deepEqual(
      delta.items.map((item) => item.id),
      ["concurrent-after-sel"],
    );
    const fresh = await log.list({ workspaceId, limit: 2 });
    assert.equal(fresh.total, 6);
    assert.equal(fresh.items[0]?.id, "concurrent-after-sel");
  });
});

void test("PostgreSQL event log search matches Russian and domain text inside payload safeArgs and response", async () => {
  await withStorage("pg-event-payload-search", 1, async (svc) => {
    const log = svc.eventLog;
    assert.ok(log);
    await log.initialize();
    const workspaceId = `payload-search-${crypto.randomUUID()}`;
    await log.append(undefined, [
      {
        id: "cli-req",
        workspaceId,
        topic: "operation.receipt",
        summary: "graph.apply (committed)",
        occurredAt: "2027-01-01T12:00:00Z",
        payload: {
          operation: "graph.apply",
          mode: "write",
          outcome: "committed",
          safeArgs: { title: 'Согласование платежей поставщикам: Проект "Север"' },
        },
      },
      {
        id: "rollback-req",
        workspaceId,
        topic: "operation.receipt",
        summary: "graph.apply (rolled_back)",
        occurredAt: "2027-01-01T12:01:00Z",
        payload: {
          operation: "graph.apply",
          mode: "write",
          outcome: "rolled_back",
          response: { kind: "validation", message: "Недостаточно оснований для домена Биллинг" },
        },
      },
    ]);
    const byArgs = await log.list({ workspaceId, search: "платежей поставщикам" });
    assert.deepEqual(
      byArgs.items.map((item) => item.id),
      ["cli-req"],
    );
    const byQuotes = await log.list({ workspaceId, search: 'Проект "Север"' });
    assert.deepEqual(
      byQuotes.items.map((item) => item.id),
      ["cli-req"],
    );
    const byResponse = await log.list({ workspaceId, search: "домена биллинг" });
    assert.deepEqual(
      byResponse.items.map((item) => item.id),
      ["rollback-req"],
    );
    const noMatch = await log.list({ workspaceId, search: "отсутствующая-подстрока" });
    assert.equal(noMatch.items.length, 0);
  });
});

const presentationFixtures = [
  ["fact", "entity.created", { outcome: "failed" }, "fact", "create", "success"],
  ["read", "operation.receipt", { mode: "read", outcome: "committed" }, "operation", "read", "success"],
  ["rollback", "operation.receipt", { mode: "write", outcome: "rolled_back" }, "operation", "write", "rolled-back"],
  ["denied", "auth.token.rejected", {}, "access", "access", "denied"],
  ["auth-other", "auth.session.created", {}, "other", "unknown", "unknown"],
  ["queued", "automation.queued", {}, "run", "run", "queued"],
  ["partial", "automation.run.finished", { status: "partial", outcome: "committed" }, "run", "run", "partial"],
  ["chunk", "fill.chunk.completed", { outcome: "committed" }, "run", "run", "running"],
  ["rest", "anything.started", {}, "other", "unknown", "unknown"],
  ["legacy", "operation.receipt", { mode: "write" }, "operation", "write", "aborted"],
] as const;
async function assertPresentationFilters(
  memory: NonNullable<GraphStorage["listEvents"]>,
  scope: Scope,
  log: NonNullable<Storage["eventLog"]>,
  signal: AbortSignal,
) {
  type Query = Parameters<typeof memory>[1];
  const queries: Query[] = [
    { category: "all" },
    { category: "errors" },
    { category: "technical" },
    { category: "changes" },
    { operation: "write", outcome: "rolled-back" },
    { operation: "create", outcome: "success" },
    { operation: "run", outcome: "partial" },
    { operation: "run", outcome: "running" },
    { outcome: "success" },
    { outcome: "denied" },
  ];
  await Promise.all(
    queries.map(async (q) => {
      const [a, b] = await Promise.all([
        memory(scope, q, signal),
        log.list({ ...q, workspaceId: scope.graphId }, signal),
      ]);
      const codes = ({ id, presentation }: (typeof a.items)[number]) => [id, presentation];
      assert.deepEqual(a.items.map(codes), b.items.map(codes), JSON.stringify(q));
    }),
  );
}

function presentationRows(workspaceId: string) {
  return presentationFixtures.map(([id, topic, payload]) => ({
    id,
    topic,
    payload,
    workspaceId,
    occurredAt: "2026-12-28T12:00:00Z",
    ...(id === "legacy" && { summary: "entity.edit (aborted)" }),
  }));
}

void test("the journal projects and filters strict event codes alike in memory and PostgreSQL", async () => {
  const workspaceId = `presentation-${crypto.randomUUID()}`;
  const scope = { graphId: workspaceId, subject: "local", revision: "1" };
  const signal = new AbortController().signal;
  const memory = createKernel({
    plugins: [createMemoryGraphStorage()],
    grants: { "graph-storage-memory": { read: [], provide: [graphStorage] } },
  });
  await memory.start();
  try {
    await memory.use(graphStorage, async (mem) => {
      assert.equal(
        (await mem.transaction(scope, signal, (tx) => tx.record("seed", "{}", presentationRows(workspaceId)))).outcome,
        "committed",
      );
      const loadMemory = mem.listEvents?.bind(mem);
      assert.ok(loadMemory);
      await withStorage("event_presentation_parity", 1, async (store) => {
        const log = store.eventLog;
        assert.ok(log);
        await log.append(undefined, presentationRows(workspaceId), signal);
        await assertPresentationFilters(loadMemory, scope, log, signal);
        const { items } = await log.list({ workspaceId, category: "all" }, signal);
        assert.deepEqual(
          items.map(({ id, presentation }) => [
            id,
            presentation?.family,
            presentation?.operation,
            presentation?.result,
          ]),
          presentationFixtures.map(([id, , , family, operation, result]) => [id, family, operation, result]).reverse(),
        );
      });
    });
  } finally {
    await memory.stop();
  }
});
