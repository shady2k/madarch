import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../../packages/contracts/graph/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../../plugins/storage/graph-memory/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { verifyGraphStorageContract } from "../graph-storage-suite.ts";
import { PG_URL } from "./pg-helpers.ts";

void test("createGraph swaps seamlessly between graph-storage-memory and graph-storage-postgres", async () => {
  await verifyGraphStorageContract(
    () =>
      createKernel({
        plugins: [createMemoryGraphStorage(), createGraph()],
        grants: {
          "graph-storage-memory": { read: [], provide: [graphStorage] },
          "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
        },
      }),
    "swap_mem",
  );
  await verifyGraphStorageContract(
    () =>
      createKernel({
        plugins: [
          createPostgres({ connectionString: PG_URL, max: 4, applicationName: "madarch_swap_pg" }),
          createPostgresGraphStorage(),
          createGraph(),
        ],
        grants: {
          postgres: { read: [], provide: [storage] },
          "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
          "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
        },
      }),
    "swap_pg",
  );
});
