import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import {
  graphStorage,
  type GraphStorage,
  type NodeListQuery,
  type Scope,
} from "../../packages/contracts/graph/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { queryNodePage } from "../../plugins/data/graph/src/node-page.ts";
import { createMemoryGraphStorage } from "../../plugins/storage/graph-memory/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { NO_ABORT, PG_URL } from "./pg-helpers.ts";

const MEMORY_GRANTS = {
  "graph-storage-memory": { read: [], provide: [graphStorage] },
} as const;

const PG_GRANTS = {
  postgres: { read: [], provide: [storage] },
  "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
} as const;

const FIXTURE_ROWS: readonly { readonly id: string; readonly label?: unknown }[] = [
  { id: "n-empty", label: "" },
  { id: "n-null", label: null },
  { id: "n-missing" },
  { id: "n-zero-1", label: "0" },
  { id: "n-zero-2", label: "00" },
  { id: "n-2", label: "2" },
  { id: "n-02", label: "02" },
  { id: "n-10", label: "10" },
  { id: "n-upper-a", label: "A" },
  { id: "n-lower-a", label: "a" },
  { id: "n-upper-b", label: "B" },
  { id: "n-item-2", label: "item 2" },
  { id: "n-item-10", label: "item 10" },
  { id: "n-item-a", label: "item A" },
  { id: "n-num", label: 5 },
  { id: "n-sci-str", label: "1e-7" },
  { id: "n-sci-num", label: 1e-7 },
  { id: "n-bool", label: true },
  { id: "n-cyr-b", label: "б" },
  { id: "n-cyr-tie-a", label: "а" },
  { id: "n-cyr-tie-z", label: "А" },
  { id: "n-tie-B", label: "same" },
  { id: "n-tie-a", label: "SAME" },
];

const EXPECTED_LABEL_ASC = [
  "n-empty",
  "n-missing",
  "n-null",
  "n-zero-1",
  "n-zero-2",
  "n-sci-num",
  "n-sci-str",
  "n-02",
  "n-2",
  "n-num",
  "n-10",
  "n-lower-a",
  "n-upper-a",
  "n-upper-b",
  "n-item-2",
  "n-item-10",
  "n-item-a",
  "n-tie-B",
  "n-tie-a",
  "n-bool",
  "n-cyr-tie-a",
  "n-cyr-tie-z",
  "n-cyr-b",
];

const EXPECTED_LABEL_DESC = [
  "n-cyr-b",
  "n-cyr-tie-a",
  "n-cyr-tie-z",
  "n-bool",
  "n-tie-B",
  "n-tie-a",
  "n-item-a",
  "n-item-10",
  "n-item-2",
  "n-upper-b",
  "n-lower-a",
  "n-upper-a",
  "n-10",
  "n-num",
  "n-02",
  "n-2",
  "n-sci-str",
  "n-sci-num",
  "n-zero-1",
  "n-zero-2",
  "n-empty",
  "n-missing",
  "n-null",
];

const EXPECTED_DEFAULT_ORDER = FIXTURE_ROWS.map((r) => r.id).sort((a, b) =>
  Buffer.compare(Buffer.from(`node:${a}`), Buffer.from(`node:${b}`)),
);

const makeRow = (id: string, label: unknown, hasLabel: boolean) => ({
  id: `node:${id}`,
  fact: {
    kind: "node",
    value: hasLabel ? { id, entityType: "sort_item", label } : { id, entityType: "sort_item" },
  },
  validFrom: "2026-01-01T00:00:00Z",
});

function extractIds(items: readonly unknown[]): string[] {
  return items.map((item) => {
    const rec = item as { readonly value?: { readonly id?: string }; readonly id?: string };
    return rec.value?.id ?? rec.id ?? "";
  });
}

async function collectPages(
  svc: GraphStorage,
  sc: Scope,
  baseQuery: Omit<NodeListQuery, "offset" | "limit">,
  limit: number,
  expected: readonly string[],
  label: string,
): Promise<void> {
  const collected: string[] = [];
  for (let offset = 0; offset <= expected.length; offset += limit) {
    const page = await queryNodePage(svc, sc, { ...baseQuery, offset, limit }, NO_ABORT());
    assert.equal(page.total, expected.length, `${label} total at offset ${String(offset)}`);
    const ids = extractIds(page.items);
    assert.deepEqual(
      ids,
      expected.slice(offset, offset + limit),
      `${label} page at offset=${String(offset)} limit=${String(limit)}`,
    );
    collected.push(...ids);
  }
  assert.deepEqual(collected, expected, `${label} full sequence (limit=${String(limit)})`);
}

async function withAdapters(fn: (name: string, svc: GraphStorage, sc: Scope) => Promise<void>): Promise<void> {
  const graphId = `sort_parity_${crypto.randomUUID()}`;
  const sc: Scope = { graphId, subject: "alice", revision: "1" };
  const seeded = FIXTURE_ROWS.map((r) => makeRow(r.id, r.label, "label" in r));

  const memKernel = createKernel({ plugins: [createMemoryGraphStorage()], grants: MEMORY_GRANTS });
  await memKernel.start();
  try {
    await memKernel.use(graphStorage, async (svc) => {
      const tx = await svc.transaction(sc, NO_ABORT(), (t) => t.upsert(seeded));
      assert.equal(tx.outcome, "committed");
      await fn("memory", svc, sc);
    });
  } finally {
    await memKernel.stop();
  }

  const pgKernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max: 1 }), createPostgresGraphStorage()],
    grants: PG_GRANTS,
  });
  await pgKernel.start();
  try {
    await pgKernel.use(graphStorage, async (svc) => {
      const tx = await svc.transaction(sc, NO_ABORT(), (t) => t.upsert(seeded));
      assert.equal(tx.outcome, "committed");
      await fn("postgres", svc, sc);
    });
  } finally {
    await pgKernel.stop();
  }
}

void test("memory and postgres produce identical node pages across sort directions and limits", async () => {
  await withAdapters(async (name, svc, sc) => {
    const base = { nodeType: "sort_item", asOf: "2026-02-01T00:00:00Z" };
    for (const limit of [1, 2, 3, 7, 25]) {
      await collectPages(
        svc,
        sc,
        { ...base, sort: { field: "label", direction: "asc" } },
        limit,
        EXPECTED_LABEL_ASC,
        `${name} asc`,
      );
      await collectPages(
        svc,
        sc,
        { ...base, sort: { field: "label", direction: "desc" } },
        limit,
        EXPECTED_LABEL_DESC,
        `${name} desc`,
      );
      await collectPages(svc, sc, base, limit, EXPECTED_DEFAULT_ORDER, `${name} default`);
    }
    await collectPages(
      svc,
      sc,
      {
        ...base,
        where: { label: "1e-7" },
        filter: { op: "contains", field: "label", value: 1e-7 },
      },
      10,
      ["n-sci-str"],
      `${name} contains 1e-7`,
    );
  });
});
