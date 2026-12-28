import { expect, it } from "bun:test";
import { queryNodePage } from "../plugins/data/graph/src/node-page.ts";
import { filterAdrs, type AdrEntity } from "../plugins/entity/adr/src/spec.ts";
import type { EntitySnapshot } from "../plugins/entity/adr/src/store.ts";

function makeAdr(id: string, title: string, confirmationVersion: number): AdrEntity {
  return {
    id,
    entityType: "adr",
    title,
    summary: "summary",
    tags: [],
    status: "accepted",
    context: "ctx",
    decision: "dec",
    consequences: "",
    date: "2026-12-28",
    version: 2,
    createdAt: "2026-12-28T00:00:00Z",
    updatedAt: "2026-12-28T00:00:00Z",
    createdBy: "user",
    updatedBy: "user",
    confirmation: { version: confirmationVersion, by: "owner", at: "2026-12-28T00:00:00Z" },
  } as unknown as AdrEntity;
}

it("filterAdrs drops stale confirmation when record version exceeds confirmation version", () => {
  const stale = makeAdr("adr-stale", "Stale ADR", 1);
  const current = makeAdr("adr-current", "Current ADR", 2);
  const snapshot = {
    entities: new Map<string, AdrEntity>([
      [stale.id, stale],
      [current.id, current],
    ]),
  } as unknown as EntitySnapshot<AdrEntity>;

  const result = filterAdrs(snapshot, { limit: 10, offset: 0 });
  const byId = new Map(result.items.map((item) => [item.id, item as Record<string, unknown>]));
  const staleItem = byId.get("adr-stale");

  expect(staleItem).toBeDefined();
  expect(staleItem ? "confirmation" in staleItem : true).toBe(false);
  expect(byId.get("adr-current")?.["confirmation"]).toEqual({
    version: 2,
    by: "owner",
    at: "2026-12-28T00:00:00Z",
  });
});

it("queryNodePage preserves original row fields for non-prefixed rows that contain fact", async () => {
  const prefixedFact = { kind: "node", value: { id: "adr-1", entityType: "adr" } };
  const plainRow = { id: "adr-2", fact: { kind: "other" }, value: { id: "adr-2", entityType: "adr" } };
  const storage = {
    read: () => Promise.resolve([]),
    write: () => Promise.resolve(),
    readNodePage: () =>
      Promise.resolve({
        items: [{ id: "node:adr-1", fact: prefixedFact }, plainRow],
        total: 2,
      }),
  };

  const page = await queryNodePage(
    storage as never,
    { graphId: "g-1", subject: "s-1", revision: "r-1" } as never,
    { nodeType: "adr", limit: 10, offset: 0 },
    new AbortController().signal,
  );

  expect(page.total).toBe(2);
  expect(page.items).toEqual([prefixedFact, plainRow]);
});
