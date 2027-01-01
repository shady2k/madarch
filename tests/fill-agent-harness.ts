import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import type { AiProviderOpenInput, AiToolGateway } from "../packages/contracts/ai/src/index.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import {
  operations,
  scopedOperations,
  type Operations,
  type RuleAuthority,
  type RunPrincipal,
} from "../packages/contracts/operations/src/index.ts";
import type { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { AGENT_PREFIXES, makeKWithHost, makeMdFixture, type MockRunFn } from "./fill-agent-fixture.ts";

const AGENT_ALLOWED_OPS: readonly string[] = [
  fillRun.name,
  "graph.schema",
  "graph.search",
  "graph.show",
  "graph.text",
  ...AGENT_PREFIXES.flatMap((p) => [`${p}.schema`, `${p}.resolve`, `${p}.upsert`, `${p}.relation.link`]),
];
const AGENT_WRITE_OPS: readonly string[] = [
  fillRun.name,
  ...AGENT_PREFIXES.flatMap((p) => [`${p}.upsert`, `${p}.relation.link`]),
];
type HostLike = ReturnType<typeof makeKWithHost>["host"];
function makeFillAuthority(host: HostLike): RuleAuthority {
  const a = host.current();
  const runId = `fill-${crypto.randomUUID()}`;
  const ruleId = "rule-fill";
  const rp: RunPrincipal = {
    runId,
    workspaceId: a.workspaceId,
    automationId: ruleId,
    principalId: a.principal.id,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: AGENT_ALLOWED_OPS,
    writeOperations: AGENT_WRITE_OPS,
  };
  return { ruleId, workspaceId: a.workspaceId, principalId: a.principal.id, runId, runPrincipal: rp };
}
const producerSelection = z.object({ producers: z.array(graphValue) });
function wantsAgent(name: string, input: Parameters<Operations["invoke"]>[1]) {
  if (name !== fillRun.name) return false;
  const parsed = producerSelection.safeParse(input);
  return parsed.success && parsed.data.producers.includes("agent");
}

const inventoryMessage = z.object({
  inventory: z.object({
    kinds: z.array(
      z.object({
        kind: z.string(),
        schema: z.object({ prefix: z.string().optional() }),
        observedCount: z.number().optional(),
      }),
    ),
  }),
});

export function parseInventory(context: AiProviderOpenInput["context"]) {
  const message = z.string().parse(context.initialMessage);
  return inventoryMessage.parse(JSON.parse(message)).inventory;
}

const searchPage = z.object({ items: z.array(z.object({ id: z.string() })).optional() }).optional();
type ToolOutput = Awaited<ReturnType<AiToolGateway["call"]>>["output"];

export function firstSearchId(output: ToolOutput): string {
  return searchPage.parse(output)?.items?.[0]?.id ?? "";
}

export function wrapScopedOps(kernel: ReturnType<typeof createKernel>, host: HostLike, base: Operations): Operations {
  const descAll = base.describeAll?.bind(base);
  return {
    list: () => base.list(),
    ...(descAll ? { describeAll: () => descAll() } : {}),
    describe: (name) => base.describe(name),
    invoke(name, input, signal) {
      if (!wantsAgent(name, input)) return base.invoke(name, input, signal);
      const auth = makeFillAuthority(host);
      const perms = host.current().permissions;
      return kernel.use(scopedOperations, (sc) =>
        sc.invoke(auth, perms, name, input, signal ?? new AbortController().signal, () => undefined),
      );
    },
  };
}
export async function withMdFixture(runFn: MockRunFn, run: (ops: Operations, dir: string) => Promise<void>) {
  const [fx, { kernel, host }] = [makeMdFixture(), makeKWithHost(runFn)];
  await kernel.start();
  try {
    await kernel.use(operations, (ops) => run(wrapScopedOps(kernel, host, ops), fx.dir));
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
}
