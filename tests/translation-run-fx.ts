import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { z } from "zod";
import { AiError, type RunPrincipal } from "../packages/contracts/ai/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { GRAPH_EVENTS, graph } from "../packages/contracts/graph/src/index.ts";
import {
  operations as operationsToken,
  scopedOperations,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
} from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { sha256Hex } from "../plugins/platform/translation/src/digest.ts";
import { createTranslation, translation } from "../plugins/platform/translation/src/index.ts";
import type { TranslationAiPort } from "../plugins/platform/translation/src/types.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

type AiOptions = {
  readonly enabled?: () => boolean;
  readonly onTranslate?: (request: Parameters<TranslationAiPort["translate"]>[0]) => Promise<void>;
};
export type RunFixture = Awaited<ReturnType<typeof createRunFixture>>;
const taskOps: ServiceToken<OperationProvider> = { name: "task.fixture.ops", version: "1.0.0" };
const workspaceOps: ServiceToken<OperationProvider> = { name: "workspace.fixture.ops", version: "1.0.0" };
const PERMISSIONS = ["task.read", "task.write", "translation.write", "workspace.read", "graph.read"];
const ALLOWED = [
  "translation.run",
  "workspace.translation-settings",
  "task.schema",
  "task.translation.read",
  "task.translation.write",
];
const WRITES = ["translation.run", "task.translation.write"];
const resolveScope = (c: OperationContext) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
const schemaOp: OperationSpec = {
  name: "task.schema",
  description: "Task schema",
  permission: "task.read",
  mode: "read",
  inputSchema: emptySchema,
  optionalInput: true,
  handler: () => Promise.resolve({ translatableFields: ["title", "description"] }),
};
const taskPlugin: Plugin = {
  manifest: { version: "0.1.0", id: "task-fixture", requires: [], provides: [taskOps] },
  setup: (ctx) => void ctx.provide(taskOps, { owner: "task", prefix: "task", operations: [schemaOp] }),
};
function workspacePlugin(settings: { languages: string[] }): Plugin {
  const settingsOp: OperationSpec = {
    name: "workspace.translation-settings",
    description: "Workspace settings",
    permission: "workspace.read",
    mode: "read",
    inputSchema: emptySchema,
    optionalInput: true,
    handler: () => Promise.resolve({ contentLanguage: "en", translationLanguages: [...settings.languages] }),
  };
  return {
    manifest: { version: "0.1.0", id: "workspace-fixture", requires: [], provides: [workspaceOps] },
    setup: (ctx) =>
      void ctx.provide(workspaceOps, { owner: "workspace", prefix: "workspace", operations: [settingsOp] }),
  };
}
function makeHost() {
  return {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "ws",
      revision: "1",
      permissions: [...PERMISSIONS],
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
}
function makeAi(options: AiOptions, calls: Parameters<TranslationAiPort["translate"]>[]) {
  const ai: TranslationAiPort = {
    isEnabled: (principal) => Boolean(principal && (options.enabled?.() ?? true)),
    translate: async (request, signal, principal) => {
      calls.push([request, signal, principal]);
      await options.onTranslate?.(request);
      return {
        translations: Object.fromEntries(Object.entries(request.items).map(([key, value]) => [key, `RU:${value}`])),
      };
    },
  };
  return ai;
}
const grants = {
  "graph-storage-memory": { read: [], provide: [{ name: "graph.storage", version: "1.0.0" }] },
  "system.graph": {
    read: [{ name: "graph.storage", version: "1.0.0" }],
    provide: [{ name: "graph", version: "1.0.0", extensions: GRAPH_EVENTS }],
  },
  "graph-operations": { read: [{ name: "graph", version: "1.0.0" }], provide: [graphOperations] },
  "events-operations": {
    read: [{ name: "graph", version: "1.0.0" }, { name: "operations.registry", version: "1.0.0" }, translation],
    provide: [],
  },
  "task-fixture": { read: [], provide: [taskOps] },
  "workspace-fixture": { read: [], provide: [workspaceOps] },
  translation: { read: [operationsToken], provide: [translation] },
  operations: {
    read: [graphOperations, taskOps, workspaceOps],
    provide: [
      { name: "operations", version: "1.0.0" },
      { name: "operations.registry", version: "1.0.0" },
      { name: "operations.scoped", version: "1.0.0" },
    ],
  },
};
type Host = ReturnType<typeof makeHost>;
function makeKernel(host: Host, settings: { languages: string[] }, ai: TranslationAiPort) {
  const ruleHost = (authority: { workspaceId: string; principalId: string }) =>
    authority.workspaceId === "ws" && authority.principalId === "alice" ? host : undefined;
  const operations = createOperations({
    validator: createContractValidator(),
    host,
    ruleHost,
    providers: [
      { token: graphOperations, owner: "graph-operations", prefix: "graph" },
      { token: taskOps, owner: "task", prefix: "task" },
      { token: workspaceOps, owner: "workspace", prefix: "workspace" },
    ],
    allowRegistration: true,
    onReceipt: { append: () => undefined },
  });
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      createGraphOperations({ resolveScope, onAccessChange: () => () => {} }),
      taskPlugin,
      workspacePlugin(settings),
      createTranslation({ ai, operations: operationsToken }),
      createGraphOperations({
        resolveScope,
        onAccessChange: () => () => {},
        mode: "events",
        translation,
        ownerPrefixes: ["task"],
      }),
      operations,
    ],
    grants,
  });
}
function runPrincipal(runId: string): RunPrincipal {
  return {
    runId,
    workspaceId: "ws",
    automationId: "translation",
    principalId: "alice",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: ALLOWED,
    writeOperations: WRITES,
  };
}
const translateRun = defineEntityTestOperation("translation.run", graphRow);

function makeSeed(kernel: ReturnType<typeof makeKernel>) {
  return (value: GraphRow, requestId: string) =>
    kernel.use(graph, (g) =>
      g.apply(
        { graphId: "ws", subject: "alice", revision: "1" },
        requestId,
        [{ kind: "node", value }],
        AbortSignal.timeout(5_000),
      ),
    );
}
function makeRun(kernel: ReturnType<typeof makeKernel>, payload: GraphRow, signal: AbortSignal) {
  const version = typeof payload["version"] === "number" ? payload["version"] : 1;
  const rp = runPrincipal(`tr-${String(version)}`);
  const authority = {
    ruleId: "translation",
    workspaceId: "ws",
    principalId: "alice",
    runId: rp.runId,
    runPrincipal: rp,
  };
  return kernel.use(scopedOperations, (scoped) =>
    translateRun.call(
      {
        invoke: (name, input, sig) =>
          scoped.invoke(authority, PERMISSIONS, name, input, sig ?? signal, () => undefined),
      },
      payload,
      signal,
    ),
  );
}
const overlayField = z.object({ status: z.string(), origin: z.string(), sourceDigest: z.string() });
const readTaskOverlay = defineEntityTestOperation(
  "task.translation.read",
  z.object({ revision: z.number(), fields: z.record(z.string(), overlayField) }).nullable(),
);
function makeOverlayReader(kernel: ReturnType<typeof makeKernel>) {
  return () => kernel.use(operationsToken, (ops) => readTaskOverlay.call(ops, { id: "t1", locale: "ru" }));
}
function makeUserTranslator(kernel: ReturnType<typeof makeKernel>) {
  return (entityId: string, targetLang: string, langs: string[], signal?: AbortSignal) =>
    kernel.use(translation, (svc) =>
      kernel.use(operationsToken, (ops) =>
        svc.translateRecord({ entityId, targetLang }, signal, {
          entityType: "task",
          sourceLang: "en",
          translationLanguages: langs,
          operations: ops,
          invoke: (name, input, sig) => ops.invoke(name, input, sig),
          principal: runPrincipal("manual-translate"),
        }),
      ),
    );
}
export async function createRunFixture(options: AiOptions = {}) {
  const settings = { languages: ["ru"] };
  const calls: Parameters<TranslationAiPort["translate"]>[] = [];
  const kernel = makeKernel(makeHost(), settings, makeAi(options, calls));
  await kernel.start();
  return {
    kernel,
    settings,
    calls,
    seed: makeSeed(kernel),
    runTranslation: (payload: GraphRow, signal = new AbortController().signal) => makeRun(kernel, payload, signal),
    readOverlay: makeOverlayReader(kernel),
    translateAsUser: makeUserTranslator(kernel),
  };
}
export const taskEvent = (version: number) => ({
  id: "node:t1",
  entityType: "task",
  kind: "node",
  version,
});
export const digestOf = sha256Hex;
export const abortError = () => new AiError("cancelled", "aborted");
