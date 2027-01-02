import { z } from "zod";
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
const positionReply = z.object({ value: z.object({ position: z.string() }) });
const positionOf = (value: Parameters<typeof positionReply.parse>[0]) => positionReply.parse(value).value.position;
const committed = { outcome: "committed" } as const;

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

const linkOptions = (id: string) => ({
  action: "link" as const,
  ...edge(id),
  canRead: () => true,
  accepts: () => true,
  metadata: { evidence: "original" },
});

test("moves preserve evidence and replay checks current rights, anchor and owner policy", async () => {
  await withGraph(async (backend) => {
    const sc = scope(),
      sig = NO_ABORT();
    await backend.apply(sc, "seed", ["parent", "a", "b"].map(node), sig);
    const link = (id: string) => backend.apply(sc, id, [], sig, { ordered: linkOptions(id) });
    await link("a");
    await link("b");
    const read = async () => (await backend.read(sc, { edgeEndpointId: "parent" }, sig)).items;
    const before = await read();
    const move = (req: string, canRead: (node: { id: string }) => boolean = () => true, singleOwner = false) =>
      backend.apply(sc, req, [], sig, {
        ordered: {
          action: "move",
          ...edge("b"),
          expectedVersion: 1,
          placement: { at: "before", edgeId: "a" },
          canRead,
          accepts: () => true,
          singleOwner,
        },
      });
    const result = await move("move");
    expect(result).toMatchObject({
      outcome: "committed",
      value: { entity: { id: "b", evidence: "original", version: 2 } },
    });
    expect(result.value?.entity).not.toHaveProperty("position");
    const after = await read();
    expect(after[0]).toEqual(before[0]);
    expect(positionOf(after[1]) < positionOf(after[0])).toBe(true);
    expect(await move("move")).toEqual(result);
    expect(await move("move", (n) => n.id !== "a")).toEqual({ outcome: "rolled_back", conflict: "placement" });
    expect(await move("move", undefined, true).catch((e: unknown) => String(e))).toContain("request conflict");
    expect(await move("stale")).toEqual({ outcome: "rolled_back", conflict: "version" });
    expect(await read()).toEqual(after);
    const events = await backend.listEvents?.(sc, { topic: "relation.updated" }, sig);
    expect(events?.items.map((e) => e.entityId)).toEqual(["b"]);
  });
});

test("inserting strictly between equal keys and changing a legacy cohort both fail without writes", async () => {
  await withGraph(async (backend) => {
    const sc = scope(),
      sig = NO_ABORT();
    await backend.apply(sc, "seed", ["parent", "a", "b", "c"].map(node), sig);
    const write = () =>
      backend.apply(sc, "insert", [], sig, {
        ordered: {
          action: "link",
          ...edge("c"),
          placement: { at: "after", edgeId: "a" },
          canRead: () => true,
          accepts: () => true,
        },
      });
    const seed = (id: string, position?: string) => ({ kind: "edge", value: { ...edge(id), position, version: 1 } });
    for (const [req, position] of [
      ["equal", "a0"],
      ["legacy", undefined],
    ] as const) {
      await backend.apply(sc, req, [seed("a", position), seed("b", "a0")], sig);
      const read = async () => (await backend.read(sc, { edgeEndpointId: "parent" }, sig)).items;
      const before = await read();
      expect(await write()).toEqual({ outcome: "rolled_back", conflict: "placement" });
      expect(await read()).toEqual(before);
    }
  });
});
