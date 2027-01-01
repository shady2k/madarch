import { expect, it } from "bun:test";
import type { GraphStorage, Justification } from "../packages/contracts/graph/src/index.ts";
import { queryNodePage } from "../plugins/data/graph/src/node-page.ts";
import { filterAdrs, type AdrEntity } from "../plugins/entity/adr/src/spec.ts";
import type { EntitySnapshot } from "../plugins/entity/adr/src/store.ts";

type ConfirmedAdr = AdrEntity & { readonly confirmation: { version: number; by: string; at: string } };
function makeAdr(id: string, title: string, confirmationVersion: number): ConfirmedAdr {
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
  };
}

it("filterAdrs drops stale confirmation when record version exceeds confirmation version", () => {
  const stale = makeAdr("adr-stale", "Stale ADR", 1);
  const current = makeAdr("adr-current", "Current ADR", 2);
  const snapshot: EntitySnapshot<AdrEntity> = {
    nodeIds: new Set([stale.id, current.id]),
    edges: new Map(),
    entities: new Map<string, AdrEntity>([
      [stale.id, stale],
      [current.id, current],
    ]),
  };

  const result = filterAdrs(snapshot, { limit: 10, offset: 0 });
  const byId = new Map(result.items.map((item) => [item.id, item]));
  const staleItem = byId.get("adr-stale");

  expect(staleItem).toBeDefined();
  expect(staleItem ? "confirmation" in staleItem : true).toBe(false);
  const currentItem = byId.get("adr-current");
  expect(currentItem && "confirmation" in currentItem ? currentItem.confirmation : undefined).toEqual({
    version: 2,
    by: "owner",
    at: "2026-12-28T00:00:00Z",
  });
});

it("fallback node pages include only nodes linked by visible active edges", async () => {
  const row = (id: string, fact: Justification["fact"]): Justification => ({
    id,
    fact,
    validFrom: "2026-12-28T00:00:00Z",
  });
  const linked = { kind: "node", value: { id: "linked", entityType: "adr" } };
  const edge = { fromId: "origin", toId: "linked", relationType: "related", active: true };
  const storage: GraphStorage = {
    transaction: () => Promise.reject(new Error("Unexpected transaction")),
    read: () =>
      Promise.resolve([
        row("node:linked", linked),
        row("node:other", { kind: "node", value: { id: "other", entityType: "adr" } }),
        row("node:malformed", { kind: "node", value: false }),
        row("edge:linked", { kind: "edge", value: edge }),
        row("edge:inactive", { kind: "edge", value: { ...edge, toId: "other", active: false } }),
      ]),
  };
  const page = await queryNodePage(
    storage,
    { graphId: "g-1", subject: "s-1", revision: "r-1" },
    {
      nodeType: "adr",
      offset: 0,
      limit: 10,
      asOf: "2026-12-29T00:00:00Z",
      relations: [{ originId: "origin", direction: "out", key: "related" }],
    },
    new AbortController().signal,
  );
  expect(page).toEqual({ items: [linked], total: 1 });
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
