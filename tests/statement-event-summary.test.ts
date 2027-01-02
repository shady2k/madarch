import assert from "node:assert/strict";
import { test } from "bun:test";
import {
  graph,
  graphStorage,
  proposedStatementName,
  type Graph,
  type Scope,
} from "../packages/contracts/graph/src/index.ts";
import {
  operationRegistry,
  type OperationContext,
  type OperationSpec,
} from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import type { PluginContext } from "../packages/plugin-api/src/index.ts";
import { createEventsOperationsPlugin } from "../plugins/data/graph-operations/src/events.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { toFeedItem } from "../plugins/page/logs/src/event-row.tsx";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const HEX = "1d101dd954ed5d40b5cf";
const DIGEST = `${HEX}00000000000000000000000000000000000000000000`;
const LONG_TEXT = "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и «Результат» операции";
const EXPECTED_LABEL = "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и…";
const EXACT_80 = `${"а".repeat(75)} итог`;

const scope: Scope = {
  graphId: "ws-stmt-summary",
  subject: "alice",
  revision: "1",
  audit: {
    actor: { kind: "user", id: "alice", name: "Alice" },
    via: "web",
    effectivePrincipal: { id: "alice", revision: "1", scope: { permissions: ["graph.read", "graph.write"] } },
  },
};

const opContext: OperationContext = {
  principal: { id: "alice", revision: "1", scope: { permissions: ["graph.read", "graph.write"] } },
  signal: new AbortController().signal,
  can: () => true,
  describeWorkspaceReads: () => [],
  visibleEntitySchemas: () => new Map(),
};

function setupBackend(): Graph {
  let store: unknown;
  const mem = createMemoryGraphStorage();
  void mem.setup({
    provide: (_t: unknown, v: unknown) => {
      store = v;
    },
    get: () => undefined,
    effect: () => {},
  } as unknown as PluginContext);

  let backend: Graph | undefined;
  const g = createGraph();
  void g.setup({
    provide: (_t: unknown, v: unknown) => {
      backend = v as Graph;
    },
    get: (t: unknown) => (t === graphStorage ? store : undefined),
    effect: () => {},
  } as unknown as PluginContext);
  assert.ok(backend);
  return backend;
}

function setupEventsList(backend: Graph) {
  const ops = new Map<string, OperationSpec>();
  const reg = {
    register(group: { operations: readonly OperationSpec[] }) {
      for (const spec of group.operations) ops.set(spec.name, spec);
      return () => {};
    },
    list: () => [...ops.values()],
  };
  const plugin = createEventsOperationsPlugin(() => scope);
  void plugin.setup({
    get: (token: unknown) => (token === graph ? backend : token === operationRegistry ? reg : undefined),
    provide: () => {},
    effect: () => {},
  } as unknown as PluginContext);
  const eventsList = ops.get("events.list");
  assert.ok(eventsList);
  return eventsList;
}

const legacyRows = [
  {
    seq: 1,
    id: "ev-1",
    workspaceId: scope.graphId,
    topic: "entity.created",
    entityType: "statement",
    entityId: "statement-old-1",
    summary: proposedStatementName(LONG_TEXT, DIGEST),
    payload: {},
    occurredAt: "2027-01-01T09:00:00.000Z",
  },
  {
    seq: 2,
    id: "ev-2",
    workspaceId: scope.graphId,
    topic: "entity.created",
    entityType: "statement",
    entityId: "statement-old-2",
    summary: proposedStatementName(EXACT_80, DIGEST),
    payload: {},
    occurredAt: "2027-01-01T09:01:00.000Z",
  },
];

test("graph.apply create and delete preserve each event summary after deletion", async () => {
  const backend = setupBackend();
  const eventsList = setupEventsList(backend);
  const id = "statement-test-1";
  const name = proposedStatementName(LONG_TEXT, DIGEST);

  await backend.apply(
    scope,
    "req-create-1",
    [{ kind: "node", value: { id, entityType: "statement", name, text: LONG_TEXT, version: 1 } }],
    opContext.signal,
  );
  await backend.apply(
    scope,
    "req-delete-1",
    [{ kind: "revoke", value: { id: `node:${id}`, revokedAt: "2027-01-01T10:05:00.000Z" } }],
    opContext.signal,
  );

  const result = (await eventsList.handler({ category: "all", limit: 20 }, opContext)) as {
    items: { topic: string; entityId?: string; summary?: string }[];
  };
  const created = result.items.find((e) => e.topic === "entity.created" && e.entityId === id);
  const deleted = result.items.find((e) => e.topic === "entity.deleted" && e.entityId === id);
  assert.equal(created?.summary, EXPECTED_LABEL);
  assert.equal(deleted?.summary, EXPECTED_LABEL);
  assert.doesNotMatch(created.summary, /\([0-9a-f]{20}\)/);
});

test("events.list strips only digest for legacy rows without text and does zero extra graph reads", async () => {
  let readCalls = 0;
  const fakeBackend = {
    read: () => {
      readCalls += 1;
      return Promise.resolve({ items: [] });
    },
    listEvents: () => Promise.resolve({ items: legacyRows }),
  } as unknown as Graph;

  const eventsList = setupEventsList(fakeBackend);
  const result = (await eventsList.handler({ category: "all", limit: 20 }, opContext)) as {
    items: { id: string; summary?: string }[];
  };
  assert.equal(readCalls, 1);
  assert.equal(
    result.items.find((e) => e.id === "ev-1")?.summary,
    "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и «Ре",
  );
  assert.equal(result.items.find((e) => e.id === "ev-2")?.summary, EXACT_80);
});

test("toFeedItem prefers cleaned event summary over current labels/records for statement row and group member", () => {
  const ctx = { operations: [] } as unknown as UiComponentContext;
  const names = new Map([["statement-1", "Текущая обновлённая подпись"]]);
  const event = {
    seq: 1,
    id: "ev-s1",
    topic: "entity.created",
    entityType: "statement",
    entityId: "statement-1",
    summary: `Исходная подпись (${HEX})`,
    occurredAt: "2027-01-01T09:00:00.000Z",
    records: { "statement-1": { type: "statement", title: "Текущая обновлённая подпись" } },
    groupEvents: [
      {
        seq: 2,
        id: "ev-s2",
        topic: "entity.created",
        entityType: "statement",
        entityId: "statement-1",
        summary: `Исходная подпись (${HEX})`,
        occurredAt: "2027-01-01T09:00:00.000Z",
        records: { "statement-1": { type: "statement", title: "Текущая обновлённая подпись" } },
      },
    ],
  };
  const item = toFeedItem(ctx, event, names, {});
  assert.equal(item.title, "Исходная подпись");
  assert.equal(item.groupEvents?.[0]?.title, "Исходная подпись");
});
