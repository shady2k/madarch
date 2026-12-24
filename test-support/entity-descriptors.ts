import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { buildEntityWiring } from "../apps/madarch/src/entities.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "../tests/dev-workspace-graph.ts";

export async function entityDescriptors() {
  const { plugins, providers, grants, opReads } = buildEntityWiring(() => ({
    graphId: "labels",
    subject: "reader",
    revision: "r1",
  }));
  const host = createTestHost(
    "reader",
    "labels",
    providers.map((p) => `${p.prefix}.read`),
  );
  const kernel = createKernel({
    plugins: [
      createMemoryGraph().plugin,
      ...plugins,
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    inspectExtensions: (token) =>
      providers.some(({ token: entity }) => entity.name === token.name) ? entityExtensions : undefined,
    grants: {
      ...grants,
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: opReads, provide: [operations] },
    },
  });
  await kernel.start();
  return kernel
    .use(operations, (api) => api.describeAll?.().filter((op) => op.collection) ?? [])
    .finally(() => kernel.stop());
}
