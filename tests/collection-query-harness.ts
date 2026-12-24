import assert from "node:assert/strict";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityBlock, entityBlock } from "../plugins/entity/block/src/index.ts";
import { createEntityCollection, entityCollection } from "../plugins/entity/data-collection/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityQuery, entityQuery } from "../plugins/entity/data-query/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntitySavedView, entitySavedView } from "../plugins/entity/saved-view/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (c: OperationContext) => ({
  graphId: c.workspaceId,
  revision: c.revision,
  subject: c.principal.id,
});

const ALL_SPECS = [
  ["data-collection", entityCollection, createEntityCollection],
  ["data-query", entityQuery, createEntityQuery],
  ["saved-view", entitySavedView, createEntitySavedView],
  ["block", entityBlock, createEntityBlock],
  ["milestone", entityMilestone, createEntityMilestone],
  ["task", entityTask, createEntityTask],
  ["repository", entityRepository, createEntityRepository],
] as const;

export async function bootEnv(
  perms?: readonly string[],
  principal = "alice",
  storage?: ReturnType<typeof createMemoryGraphStorage>,
) {
  const providers = ALL_SPECS.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const entityPlugins = ALL_SPECS.map(([, , create]) => create({ resolveScope }));
  const granted = perms ?? ALL_SPECS.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost(principal, "ws-1", [...granted]);
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      storage ?? createMemoryGraphStorage(),
      createGraph(),
      ...entityPlugins,
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      operations: { read: providers.map((p) => p.token), provide: [operations] },
      ...Object.fromEntries(
        entityPlugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  let seq = 0;
  const req = () => `r-${String(++seq)}`;
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  return { kernel, req, call, stop: () => kernel.stop() };
}

export async function createNode(
  env: Awaited<ReturnType<typeof bootEnv>>,
  prefix: string,
  fields: object,
): Promise<string> {
  const res = await env.call<{ outcome: string; value: { entity: { id: string } } }>(`${prefix}.create`, {
    requestId: env.req(),
    ...fields,
  });
  assert.equal(res.outcome, "committed");
  return res.value.entity.id;
}
