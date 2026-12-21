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
  "fill.run",
  "graph.schema",
  "graph.search",
  "graph.show",
  "graph.text",
  ...AGENT_PREFIXES.flatMap((p) => [`${p}.schema`, `${p}.resolve`, `${p}.upsert`, `${p}.relation.link`]),
];
const AGENT_WRITE_OPS: readonly string[] = [
  "fill.run",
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
const wantsAgent = (name: string, input: unknown) =>
  name === "fill.run" &&
  Boolean(
    input &&
    typeof input === "object" &&
    Array.isArray((input as { producers?: unknown }).producers) &&
    (input as { producers: unknown[] }).producers.includes("agent"),
  );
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
