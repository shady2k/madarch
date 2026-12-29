import assert from "node:assert/strict";
import { test } from "node:test";
import type { RowsResult } from "../../packages/contracts/object/src/index.ts";
import { startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

type Server = Awaited<ReturnType<typeof startBrowserServer>>;

async function seedQuery(server: Server): Promise<string> {
  const system = await server.invoke("software-system.create", { name: "Booking", requestId: "system" });
  const ownerId = (system["value"] as { entity: { id: string } }).entity.id;
  for (const [code, name, goal] of [
    ["003", "Anne", "Find train"],
    ["002", "Zoe", "Buy ticket"],
    ["001", "Bob", "Cancel ticket"],
    ["004", "Chris", "Exchange ticket"],
  ] as const) {
    await server.invoke("use-case.create", {
      requestId: `use-case-${code}`,
      identifier: `UC-${code}`,
      name,
      goal,
      ownerId,
      participants: JSON.stringify([{ id: "guest", label: "Guest", targetRef: ownerId }]),
    });
  }
  const query = await server.invoke("data-query.create", {
    requestId: "sort-query",
    slug: "sorting-test",
    title: "Use-case sorting",
    sourceOperation: "use-case.list",
    sourceKind: "doc.use-case",
  });
  return (query["value"] as { entity: { id: string } }).entity.id;
}

async function assertPages(
  server: Server,
  id: string,
  field: string,
  direction: "asc" | "desc",
  expected: readonly string[],
) {
  for (const offset of [0, 2]) {
    const page = (await server.invoke("data-query.rows", {
      id,
      offset,
      limit: 2,
      settings: { sort: { field, direction } },
    })) as unknown as RowsResult;
    assert.equal(page.total, 4);
    assert.deepEqual(page.view?.sort, { field, direction });
    assert.deepEqual(
      page.rows.map((row) => row["shortId"]),
      expected.slice(offset, offset + 2).map((code) => `UC-${code}`),
      `${field} ${direction}, offset ${String(offset)}`,
    );
  }
}

void test("use-case query sorts displayed columns before paginating in PostgreSQL", { timeout: 40_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await server.invoke("workspace.create", {
      name: "Use-case sorting",
      plugins: ["software-system", "use-case", "data-query", "saved-view"],
    });
    const id = await seedQuery(server);
    const orders = {
      shortId: ["001", "002", "003", "004"],
      title: ["003", "001", "004", "002"],
      summary: ["002", "001", "004", "003"],
      updatedAt: ["003", "002", "001", "004"],
    };
    for (const [field, ascending] of Object.entries(orders)) {
      for (const direction of ["asc", "desc"] as const) {
        const expected = direction === "asc" ? ascending : [...ascending].reverse();
        await assertPages(server, id, field, direction, expected);
      }
    }
  } finally {
    await server.stop();
  }
});
