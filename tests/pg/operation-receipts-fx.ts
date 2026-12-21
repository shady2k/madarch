import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { buildAiWiring } from "../../apps/madarch/src/ai.ts";
import { buildRuntimeWiring } from "../../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../../apps/madarch/src/host.ts";
import {
  scopedOperations,
  type RuleAuthority,
  type RunPrincipal,
} from "../../packages/contracts/operations/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createAcpProvider } from "../../plugins/ai/acp/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { chunkedBehavior } from "../ai-acp-accept-fx.ts";
import { createMockAcpSpawner } from "../ai-acp-fixture.ts";
import { PG_URL, withStorage } from "./pg-helpers.ts";

const PREFIXES = ["service", "document", "repository", "file"] as const;
const ALLOW = [
  "fill.run",
  "graph.schema",
  "graph.search",
  "graph.show",
  "graph.text",
  ...PREFIXES.flatMap((p) => [`${p}.schema`, `${p}.resolve`, `${p}.upsert`, `${p}.relation.link`]),
];
const WRITES = ["fill.run", ...PREFIXES.flatMap((p) => [`${p}.upsert`, `${p}.relation.link`])];
export const SECRET = "sk-pgsecret1234567890abcdef";
const hostFor = (ws: string, actor = "pg-auto-actor") =>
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
export function prodKernel(ws: string, docRef: () => string, omitAdapter = false) {
  const host = hostFor(ws);
  const { g, start, ops } = buildRuntimeWiring(host, "postgres", false, { worker: true });
  const profile = { id: "p-acp", command: "mock-acp", graceMs: 40, termMs: 40, killMs: 40 };
  const ai = buildAiWiring(host, PG_URL, {
    MADARCH_AI_PROFILES: JSON.stringify([profile]),
    MADARCH_AI_POLICIES: JSON.stringify([{ workspaceId: ws, enabled: true, profileId: "p-acp", driverId: "acp" }]),
  });
  const mock = createMockAcpSpawner(chunkedBehavior(docRef));
  const aiPlugins = ai.plugins.map((p) =>
    p.manifest.id === "ai.acp" ? createAcpProvider({ profiles: [profile], spawn: mock.spawn }) : p,
  );
  const gPlugins = omitAdapter ? g.plugins.filter((p) => p.manifest.id !== "operation-receipts-postgres") : g.plugins;
  const k = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL }), ...aiPlugins, ...gPlugins, ...start.plugins, ops],
    grants: {
      postgres: { read: [], provide: ["storage"] },
      ...ai.grants,
      ...g.grants,
      ...start.grants,
      operations: {
        read: [...g.opReads, ...start.opReads],
        provide: ["operations", "operations.registry", "operations.scoped"],
      },
    },
  });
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
export const runBin = (args: string[], ws: string) => {
  const access = JSON.stringify({
    workspaceId: ws,
    principal: { id: "reader" },
    revision: "1",
    permissions: ["graph.read"],
  });
  const res = spawnSync(".tmp/madarch", args, {
    env: { ...process.env, MADARCH_PG_URL: PG_URL, MADARCH_HOST_ACCESS: access },
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout.trim()) as {
    items: Array<{ actor: string; topic: string; payload: Record<string, unknown> }>;
  };
};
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
