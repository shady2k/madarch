import assert from "node:assert/strict";
import { test } from "bun:test";
import * as entityRuntime from "../packages/entity-runtime/src/index.ts";
import type { RowsResult } from "../packages/contracts/object/src/index.ts";
import type { OperationContext, OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { buildNodePageSql } from "../plugins/storage/graph/src/node-page.ts";
import { validateNodeListQuery } from "../plugins/data/graph/src/node-page.ts";
import { createQueryRowsOp } from "../plugins/entity/data-query/src/rows.ts";
import { createCollectionRowsOp } from "../plugins/entity/data-collection/src/rows.ts";
import { listTasks } from "../plugins/entity/task/src/query.ts";
import {
  graph,
  graphRow,
  type Graph,
  type GraphRow,
  type NodeListFilter,
  type NodeListQuery,
} from "../packages/contracts/graph/src/index.ts";
import type { PluginContext, ServiceToken } from "../packages/plugin-api/src/index.ts";

const makeDesc = (name: string, entityKind: string, idField = "id"): OperationDescriptor => ({
  name,
  owner: "test",
  description: name,
  mode: "read",
  entityKind,
  inputSchema: { type: "object", additionalProperties: false },
  collection: {
    space: "Test",
    label: "Items",
    titleField: "title",
    columns: ["id", "title", "group"],
    fieldKeys: ["id", "title", "group"],
    locales: {
      en: { "field-id": "ID", "field-title": "Title", "field-group": "Group" },
      ru: { "field-id": "ID", "field-title": "Название", "field-group": "Группа" },
    },
    detail: {
      operation: `${entityKind}.get`,
      idField,
      inputField: "id",
      entityField: "entity",
      titleField: "title",
    },
  },
});

function makeGraphMock(node: GraphRow & { id: string }, onRead?: () => void): Graph {
  return {
    apply: () => Promise.resolve({ outcome: "committed" }),
    read: async (_scope, query) => {
      onRead?.();
      if (query.ids?.includes(`node:${node.id}`)) {
        return { items: [{ kind: "node", value: node }] };
      }
      return { items: [] };
    },
  };
}

function makePluginCtx(backend: Graph): PluginContext {
  const signal = new AbortController().signal;
  return {
    signal,
    get: <T>(token: ServiceToken<T>) => (token.name === graph.name ? (backend as T) : undefined),
    provide: () => () => {},
    effect: () => () => {},
    log: { log: () => {} },
    withSpan: async (_name, work) => work(),
  };
}

test("readListRows is physically removed from @madarch/entity-runtime", () => {
  assert.equal("readListRows" in entityRuntime, false);
  assert.equal(typeof entityRuntime.rowSetHints, "function");
  assert.equal(typeof entityRuntime.readNodePage, "function");
  assert.equal(typeof entityRuntime.verifyParentAccess, "function");
});

test("parent access requires the requested ID in the declared detail response", async () => {
  const parent = { entityKind: "code.repository", id: "repo-1" };
  const reads = [
    makeDesc("repository.list", parent.entityKind, "key"),
    makeDesc("code.repository.get", parent.entityKind),
  ];
  const signal = new AbortController().signal;
  const verify = (result: object | null) =>
    entityRuntime.verifyParentAccess(parent, reads, () => Promise.resolve(result), signal);
  await verify({ entity: { key: parent.id } });
  for (const result of [null, { key: parent.id }, { entity: [] }, { entity: { key: "repo-2" } }]) {
    await assert.rejects(verify(result), /Parent context not found/);
  }
});

test("data-query.rows and data-collection.rows make exactly one paged source call with all predicates", async () => {
  const totalItems = 520;
  const rows = Array.from({ length: totalItems }, (_, i) => ({
    id: `item-${String(i).padStart(4, "0")}`,
    title: i % 2 === 0 ? `file${i}` : `file${i}`,
    group: i % 3 === 0 ? "alpha" : "beta",
  }));

  for (const kind of ["query", "collection"] as const) {
    const node =
      kind === "query"
        ? {
            id: "q-1",
            entityType: "data-query",
            sourceOperation: "file.list",
            filterJson: JSON.stringify({ op: "eq", field: "group", value: "alpha" }),
            sortJson: JSON.stringify({ field: "title", direction: "asc" }),
            requiredParentKind: "code.repository",
            requiredParentRelation: "contains",
          }
        : {
            id: "c-1",
            entityType: "data-collection",
            sourceOperation: "file.list",
            defaultFilterJson: JSON.stringify({ op: "eq", field: "group", value: "alpha" }),
            defaultSortJson: JSON.stringify({ field: "title", direction: "asc" }),
          };

    let listCalls = 0;
    const receivedInputs: GraphRow[] = [];
    const desc = makeDesc("file.list", "code.file");
    const repoDesc = makeDesc("repository.list", "code.repository");
    const repoGetDesc = makeDesc("code.repository.get", "code.repository");
    const signal = new AbortController().signal;

    const invoke: NonNullable<OperationContext["scopedInvoke"]> = async (name, input) => {
      if (name === repoGetDesc.name) return { entity: { id: "repo-1" } };
      if (name === desc.name) {
        listCalls++;
        const rec = graphRow.parse(input);
        receivedInputs.push(rec);
        const offset = Number(rec["offset"] ?? 0);
        const limit = Number(rec["limit"] ?? 50);
        const alpha = rows.filter((r) => r.group === "alpha");
        return { items: alpha.slice(offset, offset + limit), total: alpha.length };
      }
      throw new Error(`Unexpected invoke: ${name}`);
    };

    const op =
      kind === "query"
        ? createQueryRowsOp(makePluginCtx(makeGraphMock(node)), () => ({
            graphId: "g1",
            subject: "u1",
            revision: "1",
          }))
        : createCollectionRowsOp(makePluginCtx(makeGraphMock(node)), () => ({
            graphId: "g1",
            subject: "u1",
            revision: "1",
          }));

    const ctx: OperationContext = {
      signal,
      workspaceId: "g1",
      revision: "1",
      opaque: undefined,
      principal: { id: "u1", types: ["*"] },
      describeWorkspaceReads: () => [desc, repoDesc, repoGetDesc],
      scopedInvoke: invoke,
    };

    const res = (await op.handler(
      {
        id: kind === "query" ? "q-1" : "c-1",
        offset: 50,
        limit: 25,
        search: "file",
        ...(kind === "query" ? { contextRef: { entityKind: "code.repository", id: "repo-1" } } : {}),
        relationScope: { origin: { entityKind: "code.repository", id: "repo-1" }, key: "owns", direction: "out" },
      },
      ctx,
    )) as RowsResult;

    assert.equal(listCalls, 1, `${kind}: expected exactly 1 source list call`);
    assert.equal(receivedInputs[0]?.["offset"], 50);
    assert.equal(receivedInputs[0]?.["limit"], 25);
    assert.equal(receivedInputs[0]?.["search"], "file");
    assert.deepEqual(receivedInputs[0]?.["sort"], { field: "title", direction: "asc" });
    assert.ok(receivedInputs[0]?.["filter"]);
    const rels = receivedInputs[0]?.["relations"] as { originId: string; key: string; direction: string }[];
    assert.equal(rels.length, kind === "query" ? 2 : 1);
    assert.equal(res.total, rows.filter((r) => r.group === "alpha").length);
    assert.equal(res.rows.length, 25);
    assert.equal(res.offset, 50);
    assert.equal(res.limit, 25);
    assert.equal(res.idField, "id");
    assert.equal(res.titleField, "title");
    assert.equal(res.fields?.length, 3);

    // Empty page past total still returns exact total and metadata in 1 source call
    listCalls = 0;
    const emptyRes = (await op.handler(
      {
        id: kind === "query" ? "q-1" : "c-1",
        offset: 9999,
        limit: 25,
        ...(kind === "query" ? { contextRef: { entityKind: "code.repository", id: "repo-1" } } : {}),
      },
      ctx,
    )) as RowsResult;
    assert.equal(listCalls, 1, `${kind}: empty page must still make exactly 1 source list call`);
    assert.equal(emptyRes.rows.length, 0);
    assert.equal(emptyRes.total, rows.filter((r) => r.group === "alpha").length);
    assert.equal(emptyRes.fields?.length, 3);
  }
});

test("buildNodePageSql parameterizes fields, uses natural sort, strpos search, EXISTS relations, and CTE count", () => {
  const { sql, params } = buildNodePageSql(
    "ws-1",
    {
      nodeType: "file",
      offset: 50,
      limit: 25,
      search: "100%_test",
      sort: { field: "title", direction: "asc" },
      filter: { op: "and", items: [{ op: "eq", field: "status", value: "active" }] },
      relations: [
        { originId: "repo-1", key: "contains", direction: "in" },
        { originId: "dir-1", key: "owns", direction: "out" },
      ],
    },
    "2026-12-28T00:00:00.000Z",
    "^[0-9]{4}-[0-9]{2}-[0-9]{2}T",
  );
  assert.match(sql, /WITH filtered AS/);
  assert.match(sql, /counted AS/);
  assert.match(sql, /LEFT JOIN paged p ON true/);
  assert.match(sql, /strpos\(lower\(/);
  assert.match(sql, /regexp_matches\(translate\(/);
  assert.match(sql, /EXISTS \(/);
  assert.match(sql, /LIMIT \$\d+ OFFSET \$\d+/);
  // Field names and search strings must be bound params, never interpolated raw
  assert.equal(sql.includes("100%_test"), false);
  assert.equal(sql.includes("'status'"), false);
  assert.equal(sql.includes("'title'"), false);
  assert.ok(params.includes("100%_test"));
  assert.ok(params.includes("status"));
  assert.ok(params.includes("title"));
  assert.ok(params.includes("repo-1"));
  assert.ok(params.includes("dir-1"));
  assert.match(sql, /row_number\(\) OVER \(ORDER BY/);
  assert.match(sql, /ORDER BY p\._rn ASC NULLS FIRST/);
});

test("offset > 100000 is preserved end-to-end through buildNodeListQuery and rows ops", () => {
  const q = entityRuntime.buildNodeListQuery("file", { offset: 100001, limit: 25 });
  assert.equal(q.offset, 100001);
  assert.equal(q.limit, 25);
  assert.equal(entityRuntime.pageInput.offset.maximum, Number.MAX_SAFE_INTEGER);
});

test("fields metadata without fieldKeys is independent of current page rows", async () => {
  const descWithoutFieldKeys: OperationDescriptor = {
    name: "task.list",
    owner: "test",
    description: "task.list",
    mode: "read",
    entityKind: "work.task",
    inputSchema: { type: "object", additionalProperties: false },
    collection: {
      space: "Work",
      label: "Tasks",
      titleField: "title",
      columns: ["id", "title"],
      fields: { id: "ID", title: "Title", status: "Status" },
      detail: {
        operation: "work.task.get",
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
      },
    },
  };

  const pages = [
    { items: [{ id: "t-1", title: "A", extraOnlyOnPage0: "x" }], total: 2 },
    { items: [{ id: "t-2", title: "B", extraOnlyOnPage1: "y" }], total: 2 },
    { items: [], total: 2 },
  ];

  for (const kind of ["query", "collection"] as const) {
    const node =
      kind === "query"
        ? { id: "q-meta", entityType: "data-query", sourceOperation: "task.list" }
        : { id: "c-meta", entityType: "data-collection", sourceOperation: "task.list" };
    let callIdx = 0;
    const op =
      kind === "query"
        ? createQueryRowsOp(makePluginCtx(makeGraphMock(node)), () => ({ graphId: "g1", subject: "u1", revision: "1" }))
        : createCollectionRowsOp(makePluginCtx(makeGraphMock(node)), () => ({
            graphId: "g1",
            subject: "u1",
            revision: "1",
          }));
    const ctx: OperationContext = {
      workspaceId: "g1",
      revision: "1",
      opaque: undefined,
      signal: new AbortController().signal,
      principal: { id: "u1", types: ["*"] },
      describeWorkspaceReads: () => [descWithoutFieldKeys],
      scopedInvoke: async () => pages[callIdx++],
    };

    const r0 = (await op.handler({ id: node.id, offset: 0, limit: 1 }, ctx)) as RowsResult;
    const r1 = (await op.handler({ id: node.id, offset: 1, limit: 1 }, ctx)) as RowsResult;
    const rEmpty = (await op.handler({ id: node.id, offset: 100001, limit: 1 }, ctx)) as RowsResult;

    assert.deepEqual(r0.fields, r1.fields, `${kind}: fields must match across pages`);
    assert.deepEqual(r0.fields, rEmpty.fields, `${kind}: fields must match on empty page`);
    assert.deepEqual(
      r0.fields?.map((f) => f.key),
      ["id", "title", "status"],
    );
    assert.equal(rEmpty.offset, 100001);
    assert.equal(rEmpty.total, 2);
  }
});

test("combining max-depth saved filter with settings filter and extraFilter stays valid", () => {
  const nest = (depth: number): NodeListFilter =>
    depth === 0 ? { op: "eq", field: "status", value: "active" } : { op: "and", items: [nest(depth - 1)] };
  const depth8 = nest(8);
  const combined = { op: "and" as const, items: [depth8, { op: "eq" as const, field: "group", value: "alpha" }] };
  const query = entityRuntime.buildNodeListQuery(
    "task",
    { offset: 0, limit: 25, filter: combined },
    { op: "and", items: [{ op: "eq", field: "priority", value: "high" }] },
  );
  // Must pass graph validation AND compile to SQL without throwing depth exceeded
  assert.doesNotThrow(() => validateNodeListQuery(query));
  assert.doesNotThrow(() => buildNodePageSql("ws-1", query, "2026-12-28T00:00:00.000Z", "^[0-9]{4}-"));
});

test("task.list routes tag, tracker, externalKey through queryNodes without snapshot fallback", async () => {
  let readCalls = 0;
  let capturedQuery: NodeListQuery | undefined;
  const backend: Graph = {
    apply: () => Promise.resolve({ outcome: "committed" }),
    read: async () => {
      readCalls++;
      return { items: [] };
    },
    queryNodes: async (_scope, query) => {
      capturedQuery = query;
      return { items: [], total: 42 };
    },
  };
  const rt = {
    backend,
    lifecycle: new AbortController().signal,
    resolveScope: () => ({ graphId: "g1", subject: "u1", revision: "1" }),
    assertActive: () => {},
    maxPages: 1,
    pageSize: 25,
    now: () => "2026-12-28T00:00:00.000Z",
  };
  const ctx: OperationContext = {
    revision: "1",
    opaque: undefined,
    signal: new AbortController().signal,
    principal: { id: "u1", types: ["*"] },
    workspaceId: "g1",
  };

  const input = {
    tag: "backend",
    tracker: "Multica",
    externalKey: "ALX-5629",
    limit: 25,
    offset: 25,
    search: "rows",
    sort: { field: "title", direction: "asc" },
  } satisfies Parameters<typeof listTasks>[2] & Pick<NodeListQuery, "search" | "sort">;
  const res = await listTasks(rt, ctx, input);
  assert.equal(readCalls, 0, "task.list must not fall back to full snapshot read()");
  assert.equal(res.total, 42);
  assert.ok(capturedQuery);
  assert.equal(capturedQuery?.offset, 25);
  assert.equal(capturedQuery?.limit, 25);
  assert.equal(capturedQuery?.search, "rows");
  assert.deepEqual(capturedQuery?.sort, { field: "title", direction: "asc" });
  assert.deepEqual(capturedQuery?.arrayContains, [{ field: "tags", value: "backend" }]);
  assert.deepEqual(capturedQuery?.nodeFields, [
    { field: "tracker", value: "Multica", ignoreCase: true },
    { field: "externalKey", value: "ALX-5629", ignoreCase: false },
  ]);

  const { sql, params } = buildNodePageSql("ws-1", capturedQuery!, "2026-12-28T00:00:00.000Z", "^[0-9]{4}-");
  assert.match(sql, /@>/);
  assert.match(sql, /lower\(btrim\(/);
  assert.match(sql, /btrim\(/);
  assert.ok(params.includes(JSON.stringify(["backend"])));
  assert.ok(params.includes("multica"));
  assert.ok(params.includes("ALX-5629"));
});
