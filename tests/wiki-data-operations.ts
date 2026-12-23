import type { Scope } from "../packages/contracts/graph/src/index.ts";
import {
  operations,
  type OperationContext,
  type OperationProvider,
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

export async function withOperations(
  entities: readonly (readonly [string, ServiceToken<OperationProvider>, Plugin])[],
  run: (invoke: <T = unknown>(name: string, input: unknown) => Promise<T>) => Promise<void>,
): Promise<void> {
  const host = createTestHost(
    "alice",
    "wiki-data",
    entities.flatMap(([prefix]) => [`${prefix}.read`, `${prefix}.write`]),
  );
  const providers = entities.map(([prefix, token]) => ({ prefix, token, owner: prefix }));
  const plugins = [
    createMemoryGraphStorage(),
    createGraph(),
    ...entities.map(([, , plugin]) => plugin),
    createOperations({ host, providers, validator: createContractValidator() }),
  ];
  const grants = Object.fromEntries(
    plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await run(
      <T>(name: string, input: unknown) => kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>,
    );
  } finally {
    await kernel.stop();
  }
}
