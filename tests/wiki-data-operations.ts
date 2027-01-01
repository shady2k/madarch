import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import type { Justification, Scope } from "../packages/contracts/graph/src/index.ts";
import {
  operations,
  type OperationContext,
  type OperationProvider,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

export const resolveScope = (context: OperationContext): Scope => ({
  graphId: context.workspaceId,
  subject: context.principal.id,
  revision: context.revision,
});

type EntityFixtures = readonly (readonly [string, ServiceToken<OperationProvider>, Plugin])[];

export function withOperations(
  entities: EntityFixtures,
  run: (invoke: <T = unknown>(name: string, input: unknown) => Promise<T>) => Promise<void>,
  items?: readonly Justification[],
): Promise<void> {
  return withOperationsApi(
    entities,
    (api) => run(<T>(name: string, input: unknown) => api.invoke(name, input) as Promise<T>),
    items,
  );
}

export async function withOperationsApi(
  entities: EntityFixtures,
  run: (api: Operations) => Promise<void>,
  items?: readonly Justification[],
): Promise<void> {
  const host = createTestHost(
    "alice",
    "wiki-data",
    entities.flatMap(([prefix]) => [`${prefix}.read`, `${prefix}.write`]),
  );
  const providers = entities.map(([prefix, token]) => ({ prefix, token, owner: prefix }));
  const plugins = [
    createMemoryGraphStorage(items ? { graphId: "wiki-data", items } : undefined),
    createGraph(),
    ...entities.map(([, , plugin]) => plugin),
    createOperations({ host, providers, validator: createContractValidator() }),
  ];
  const grants = Object.fromEntries(
    plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
  );
  const kernel = createKernel({
    plugins,
    grants,
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  try {
    await kernel.use(operations, run);
  } finally {
    await kernel.stop();
  }
}
