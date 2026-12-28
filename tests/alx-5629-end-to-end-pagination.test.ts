import assert from "node:assert/strict";
import { test } from "bun:test";
import * as entityRuntime from "../packages/entity-runtime/src/index.ts";
import type { RowsResult } from "../packages/contracts/object/src/index.ts";
import type { OperationContext, OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { buildNodePageSql } from "../plugins/storage/graph/src/node-page.ts";
import { createQueryRowsOp } from "../plugins/entity/data-query/src/rows.ts";
import { createCollectionRowsOp } from "../plugins/entity/data-collection/src/rows.ts";
import { graph, type Graph } from "../packages/contracts/graph/src/index.ts";
import type { PluginContext } from "../packages/plugin-api/src/index.ts";

const makeDesc = (name: string, entityKind: string, idField = "id"): OperationDescriptor => ({
  name,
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

function makeGraphMock(node: Record<string, unknown>, onRead?: () => void): Graph {
  return {
    apply: () => Promise.resolve({ outcome: "committed" }),
    read: async (_scope, query) => {
      onRead?.();
      if (query.ids?.includes(`node:${String(node["id"])}`)) {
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
    get: (token: unknown) => (token === graph ? (backend as never) : undefined),
    provide: () => {},
    effect: () => {},
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  } as unknown as PluginContext;
}

test("readListRows is physically removed from @madarch/entity-runtime", () => {
  assert.equal("readListRows" in entityRuntime, false);
  assert.equal(typeof entityRuntime.rowSetHints, "function");
  assert.equal(typeof entityRuntime.readNodePage, "function");
  assert.equal(typeof entityRuntime.verifyParentAccess, "function");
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
    const receivedInputs: Record<string, unknown>[] = [];
    const desc = makeDesc("file.list", "code.file");
    const repoDesc = makeDesc("repository.list", "code.repository");
    const repoGetDesc = makeDesc("code.repository.get", "code.repository");
    const signal = new AbortController().signal;

    const invoke = async (name: string, input: unknown) => {
      if (name === "code.repository.get") return { entity: { id: "repo-1" } };
      if (name === "file.list") {
        listCalls++;
        const rec = input as Record<string, unknown>;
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
      principal: { id: "u1", permissions: ["*"], types: ["*"] },
      describeWorkspaceReads: () => [desc, repoDesc, repoGetDesc],
      scopedInvoke: invoke,
    } as unknown as OperationContext;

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
  assert.match(sql, /regexp_matches\(lower\(/);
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
});
