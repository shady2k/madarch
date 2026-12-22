import type { Ai, AiPolicy, AiTool, RunPrincipal } from "../packages/contracts/ai/src/index.ts";
import { aiFor, aiProvider, aiStore } from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createAcpProvider } from "../plugins/ai/acp/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";
import { createMockAcpSpawner, type MockAgentBehavior } from "./ai-acp-fixture.ts";

export const sig = () => new AbortController().signal;
const makeHost = () => {
  const st = { principal: { id: "alice" }, workspaceId: "ws-1", revision: "1", permissions: ["ai.use"], signal: sig() };
  return { current: () => st, subscribe: () => () => undefined };
};
const POLICY: AiPolicy = {
  workspaceId: "ws-1",
  enabled: true,
  profileId: "p1",
  driverId: "acp",
  maxTokens: 100,
};
export const TOOLS: readonly AiTool[] = [
  {
    name: "graph.read",
    description: "read",
    mode: "read",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "entity.write",
    description: "write",
    mode: "write",
    parameters: {
      type: "object",
      properties: { name: { type: "string" }, apiKey: { type: "string" } },
      required: ["name"],
    },
  },
];
export const mkPrincipal = (runId: string, patch?: Partial<RunPrincipal>): RunPrincipal => ({
  workspaceId: "ws-1",
  automationId: "auto-1",
  runId,
  principalId: "alice",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  allowedOperations: ["graph.read", "entity.write"],
  writeOperations: ["entity.write"],
  ...patch,
});
type AcpOpts = {
  unreapable?: boolean;
  ignoreGrace?: boolean;
  maxQueue?: number;
  timeoutMs?: number;
  captureEnv?: (env: NodeJS.ProcessEnv) => void;
};
export async function withAcp(
  behavior: MockAgentBehavior,
  opts: AcpOpts,
  fn: (ai: Ai, mock: ReturnType<typeof createMockAcpSpawner>) => Promise<void>,
) {
  const mock = createMockAcpSpawner(behavior, opts);
  const [pTok, cTok] = [aiProvider("acp"), aiFor("auto.acp")];
  const k = createKernel({
    plugins: [
      createMemoryAiStorage([POLICY]),
      createAcpProvider({
        profiles: [{ id: "p1", command: "mock", graceMs: 40, termMs: 40, killMs: 40 }],
        spawn: mock.spawn,
      }),
      createAiPlatform({
        host: makeHost(),
        consumers: ["auto.acp"],
        driverIds: ["acp"],
        observer: { maxQueue: opts.maxQueue ?? 32, timeoutMs: opts.timeoutMs ?? 200 },
      }),
    ],
    grants: {
      "ai-storage-memory": { read: [], provide: [aiStore.name] },
      "ai.acp": { read: [], provide: [pTok.name] },
      "platform.ai": { read: [aiStore.name, pTok.name], provide: [cTok.name] },
    },
  });
  await k.start();
  try {
    await k.use(cTok, (ai) => fn(ai, mock));
  } finally {
    await k.stop();
  }
}

export function defer(): { promise: Promise<undefined>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<undefined>((r) => {
    resolve = () => {
      r(undefined);
    };
  });
  return { promise, resolve };
}
