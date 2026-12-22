import { expect, test } from "bun:test";
import { graph, type Graph } from "../../packages/contracts/graph/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_URL } from "./pg-helpers.ts";

async function withGraph(run: (backend: Graph) => Promise<void>) {
  const plugins = [createPostgres({ connectionString: PG_URL, max: 4 }), createPostgresGraphStorage(), createGraph()];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await kernel.use(graph, run);
  } finally {
    await kernel.stop();
  }
}

const group = { fromId: "parent", relationType: "contains" };
const scope = () => ({ graphId: crypto.randomUUID(), subject: "fixture", revision: "1" });
const node = (id: string) => ({ kind: "node", value: { id, entityType: id === "parent" ? "container" : "item" } });
const edge = (id: string) => ({ ...group, id, toId: id, active: true });
const positionOf = (value: unknown) => (value as { value: { position: string } }).value.position;
const committed = { outcome: "committed" };

test("ordered writes serialize on PostgreSQL and include hidden neighbors without rewriting them", async () => {
  await withGraph(async (backend) => {
    const sc = scope(),
      sig = NO_ABORT();
    expect(await backend.apply(sc, "seed", ["parent", "a", "hidden", "b", "c"].map(node), sig)).toEqual(committed);
    const write = (id: string, req: string, placement: { at: "last" } | { at: "before"; edgeId: string }) =>
      backend.apply(sc, req, [], sig, {
        ordered: { action: "link", ...edge(id), placement, canRead: (n) => n.id !== "hidden", accepts: () => true },
      });
    const append = (id: string) => write(id, id, { at: "last" });
    expect(await append("a")).toMatchObject(committed);
    await backend.apply(
      sc,
      "hidden seed",
      [{ kind: "edge", value: { ...edge("hidden"), position: "a1", version: 1 } }],
      sig,
    );
    const read = async (id: string) => (await backend.read(sc, { ids: [`edge:${id}`] }, sig)).items[0];
    const hidden = await read("hidden");
    expect((await write("b", "denied", { at: "before", edgeId: "hidden" })).outcome).toBe("rolled_back");
    const results = await Promise.all([append("b"), append("c")]);
    expect(results.map((r) => r.outcome)).toEqual(["committed", "committed"]);
    expect([positionOf(await read("b")), positionOf(await read("c"))].sort()).toEqual(["a2", "a3"]);
    expect(await append("b")).toEqual(results[0]);
    expect(await read("hidden")).toEqual(hidden);
  });
});
