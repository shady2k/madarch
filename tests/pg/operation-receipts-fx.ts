import { type GraphRow } from "../../packages/contracts/graph/src/index.ts";
import { eventLog } from "../../packages/contracts/event-log/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { access, withApp } from "./app-server.ts";
import assert from "node:assert/strict";
import { buildAiWiring } from "../../apps/madarch/src/ai.ts";
import { buildRuntimeWiring } from "../../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../../apps/madarch/src/host.ts";
import {
  scopedOperations,
  type RuleAuthority,
  type RunPrincipal,
  operationRegistry,
  operations,
} from "../../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../../packages/entity-runtime/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createAcpProvider } from "../../plugins/ai/acp/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { chunkedBehavior } from "../ai-acp-accept-fx.ts";
import { createMockAcpSpawner } from "../ai-acp-fixture.ts";
import { PG_URL, withStorage } from "./pg-helpers.ts";

const PREFIXES = ["service", "symbol", "repository", "file", "statement", "software-system"] as const;
const ALLOW = [
  "fill.run",
  "graph.schema",
  "graph.search",
  "graph.show",
  "graph.text",
  ...PREFIXES.flatMap((p) => [
    `${p}.schema`,
    `${p}.resolve`,
    `${p}.upsert`,
    `${p}.upsert-batch`,
    `${p}.relation.link`,
    `${p}.relation.link-batch`,
  ]),
];
const WRITES = [
  "fill.run",
  ...PREFIXES.flatMap((p) => [`${p}.upsert`, `${p}.upsert-batch`, `${p}.relation.link`, `${p}.relation.link-batch`]),
];
export const SECRET = "sk-pgsecret1234567890abcdef";
const hostFor = (ws: string, actor = "pg-auto-actor", extraPermissions: readonly string[] = []) =>
  readHost({
    MADARCH_HOST_ACCESS: JSON.stringify({
      workspaceId: ws,
      principal: { id: actor },
      revision: "1",
      permissions: [
        "ai.use",
        "automation.read",
        "automation.write",
        "fill.read",
        "fill.write",
        "graph.read",
        ...PREFIXES.flatMap((p) => [`${p}.read`, `${p}.write`]),
        ...extraPermissions,
      ],
    }),
  });
export const authFor = (
  ws: string,
  runId: string,
  patch?: Partial<RunPrincipal> & { ruleId?: string },
): RuleAuthority => {
  const { ruleId = "pg-rule-1", ...rest } = patch ?? {};
  const rp: RunPrincipal = {
    runId,
    workspaceId: ws,
    automationId: ruleId,
    principalId: "pg-auto-actor",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: ALLOW,
    writeOperations: WRITES,
    ...rest,
  };
  return { ruleId, workspaceId: ws, principalId: "pg-auto-actor", runId, runPrincipal: rp };
};
function wireAi(ws: string, host: ReturnType<typeof hostFor>, docRef: () => string) {
  const profile = { id: "p-acp", command: "mock-acp", graceMs: 40, termMs: 40, killMs: 40 };
  const ai = buildAiWiring(host, PG_URL, {
    MADARCH_AI_PROFILES: JSON.stringify([profile]),
    MADARCH_AI_POLICIES: JSON.stringify([{ workspaceId: ws, enabled: true, profileId: "p-acp", driverId: "acp" }]),
  });
  const mock = createMockAcpSpawner(chunkedBehavior(docRef));
  const aiPlugins = ai.plugins.map((p) =>
    p.manifest.id === "ai.acp" ? createAcpProvider({ profiles: [profile], spawn: mock.spawn }) : p,
  );
  return { plugins: aiPlugins, grants: ai.grants };
}
export function prodKernel(
  ws: string,
  docRef: () => string,
  omitAdapter = false,
  extraPermissions: readonly string[] = [],
) {
  const host = hostFor(ws, "pg-auto-actor", extraPermissions);
  const registry: { kernel?: ReturnType<typeof createKernel> } = {};
  const { g, start, ops } = buildRuntimeWiring(host, "postgres", false, {
    worker: true,
    eventRegistry: () => registry.kernel?.events() ?? [],
  });
  const ai = wireAi(ws, host, docRef);
  const gPlugins = omitAdapter ? g.plugins.filter((p) => p.manifest.id !== "operation-receipts-postgres") : g.plugins;
  const k = createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL, eventLog: true }),
      ...ai.plugins,
      ...gPlugins,
      ...start.plugins,
      ops,
    ],
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    grants: {
      postgres: { read: [], provide: [storage, eventLog] },
      ...ai.grants,
      ...g.grants,
      ...start.grants,
      operations: {
        read: [...g.opReads, ...start.opReads],
        provide: [operations, operationRegistry, scopedOperations],
      },
    },
  });
  registry.kernel = k;
  return { k, host };
}
export const invokeSc = (
  k: ReturnType<typeof createKernel>,
  host: ReturnType<typeof hostFor>,
  auth: RuleAuthority,
  op: string,
  input: object,
) =>
  k.use(scopedOperations, (sc) =>
    sc.invoke(auth, host.current().permissions, op, input, new AbortController().signal, () => undefined),
  );
export const runBin = (ws: string) =>
  withApp(
    async ({ post }) => {
      const res = await post("events.list", { topic: "operation.receipt" });
      assert.equal(res.status, 200);
      return (
        (await res.json()) as {
          value: { items: Array<{ actor: string; topic: string; payload: GraphRow }> };
        }
      ).value;
    },
    { MADARCH_HOST_ACCESS: access(ws, ["graph.read"]) },
  );
export const setTrigger = (fn: string, drop = false) =>
  withStorage(drop ? "pg_rec_drop" : "pg_rec_trig", 1, async (svc) => {
    const r = await svc.transaction(new AbortController().signal, async (tx) => {
      if (drop) {
        await tx.query(`DROP TRIGGER IF EXISTS ${fn} ON madarch_events`);
        await tx.query(`DROP FUNCTION IF EXISTS ${fn}()`);
        return;
      }
      await tx.query(
        `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN IF NEW.entity_id = 'run-append-fail' THEN RAISE EXCEPTION 'audit_down'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`,
      );
      await tx.query(`CREATE TRIGGER ${fn} BEFORE INSERT ON madarch_events FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    });
    assert.equal(r.outcome, "committed");
  });
