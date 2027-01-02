import assert from "node:assert/strict";
import fixtures from "../../design/doop-screen-fixtures.json";
import { edgeId, entityId } from "../../packages/entity-runtime/src/identity.ts";
import { callApp } from "../../test-support/app-server.ts";

type WorkflowRule = { workspaceId: string; principalId: string; ruleId: string; revision: string };
type SeedStatus = "queued" | "running" | "completed" | "partial";

const RUNNING_NODES = [
  {
    id: "scan",
    title: "Repositories",
    kind: "repository",
    unit: "",
    pluginId: "fill.git",
    pluginName: "Git",
    dependsOn: [],
    reason: "selected",
    status: "done",
    counters: { created: 42, updated: 4 },
  },
  {
    id: "components",
    title: "Components",
    kind: "component",
    unit: "",
    pluginId: "fill.ast",
    pluginName: "AST",
    dependsOn: ["scan"],
    reason: "dependency",
    status: "done",
    counters: { created: 44, updated: 8 },
  },
  {
    id: "fill-gaps",
    title: "Fill missing data",
    kind: "glossary_term",
    unit: "",
    pluginId: "fill.agent",
    pluginName: "Agent gap fill",
    dependsOn: ["scan"],
    reason: "gap",
    status: "running",
    counters: {},
  },
];

const PARTIAL_NODES = [
  {
    id: "scan",
    title: "Repositories",
    kind: "repository",
    unit: "",
    pluginId: "fill.git",
    pluginName: "Git",
    dependsOn: [],
    reason: "selected",
    status: "done",
    counters: { created: 42, updated: 1 },
  },
  {
    id: "components",
    title: "Components",
    kind: "component",
    unit: "",
    pluginId: "fill.ast",
    pluginName: "AST",
    dependsOn: ["scan"],
    reason: "dependency",
    status: "failed",
    error: "Dependency failed",
    counters: {},
  },
  {
    id: "verify",
    title: "Fill missing data",
    kind: "glossary_term",
    unit: "",
    pluginId: "fill.agent",
    pluginName: "Agent gap fill",
    dependsOn: ["components"],
    reason: "gap",
    status: "skipped",
    skipReason: "dependency",
    counters: {},
  },
];

const PLAN_NODES: Readonly<Partial<Record<SeedStatus, readonly object[]>>> = {
  running: RUNNING_NODES,
  partial: PARTIAL_NODES,
};

function runRecord(rule: WorkflowRule, runId: string, status: SeedStatus, startedAt: string) {
  return {
    workspaceId: rule.workspaceId,
    ruleId: rule.ruleId,
    ruleRevision: rule.revision,
    principalId: rule.principalId,
    runId,
    name: rule.ruleId,
    status,
    ...(status === "queued" ? { queuedAt: startedAt } : { startedAt }),
    ...(status === "completed" || status === "partial" ? { finishedAt: startedAt } : {}),
    ...(status === "partial" ? { error: "Dependency failed" } : {}),
    trigger: { kind: "manual" },
  };
}

async function seedWorkflowRuns(origin: string, cookie: string, ids: Map<string, string>) {
  const installed = await callApp(origin, ["invoke", "automation.rule.ensure-defaults"], cookie);
  assert.equal(installed.status, 0, JSON.stringify(installed.output));
  const rules = await callApp(origin, ["invoke", "automation.rule.list"], cookie);
  assert.equal(rules.status, 0, JSON.stringify(rules.output));
  const rule = (rules.output as { items: WorkflowRule[] }).items.find(({ ruleId }) => ruleId === "fill-from-sources");
  assert.ok(rule, "The Product Management template needs the fill workflow");
  const { withStorage, NO_ABORT } = await import("../../tests/pg/pg-helpers.ts");
  const startedAt = new Date().toISOString();
  // Persist the lifecycle snapshots without putting jobs on the worker queue.
  await withStorage("doop_screen_fixtures", 1, async (storage) => {
    const response = await storage.transaction(NO_ABORT(), async (tx) => {
      for (const status of ["queued", "running", "completed", "partial"] as const) {
        const runId = crypto.randomUUID();
        const record = runRecord(rule, runId, status, startedAt);
        await tx.query(
          "INSERT INTO automation_runs (workspace_id, run_id, started_at, record) VALUES ($1, $2, $3, $4::jsonb)",
          [rule.workspaceId, runId, startedAt, JSON.stringify(record)],
        );
        const nodes = PLAN_NODES[status];
        if (nodes) {
          const event = { at: startedAt, kind: "progress", value: { type: "plan.initialized", nodes } };
          await tx.query(
            "INSERT INTO automation_progress (workspace_id, run_id, sequence, record) VALUES ($1, $2, 0, $3::jsonb)",
            [rule.workspaceId, runId, JSON.stringify(event)],
          );
        }
        ids.set(`fill-${status}`, runId);
      }
    });
    assert.equal(response.outcome, "committed");
  });
}

async function loginCookie(origin: string) {
  const login = await fetch(`${origin}/api/auth/local`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(login.status === 204 && cookie, `Fixture login returned ${String(login.status)}`);
  return cookie;
}

export function substituteIds(value: string, ids: ReadonlyMap<string, string>, encode: (id: string) => string): string {
  return value.replace(/\{([\w-]+)\}/g, (_, key: string) => {
    const id = ids.get(key);
    if (!id) throw new Error(`Unknown seed ID '${key}'`);
    return encode(id);
  });
}

type SeedFact = { kind: string; type: string };
type ScreenFixture = { input: object; operation?: string; saveId?: string; fact?: SeedFact };

// Visual fixtures deliberately include ungrounded records to render their review state.
async function storeScreenFact(workspaceId: string, kind: string, value: { id: string } & Record<string, unknown>) {
  const { withStorage, NO_ABORT } = await import("../../tests/pg/pg-helpers.ts");
  const result = await withStorage("doop_screen_graph", 1, (storage) =>
    storage.transaction(NO_ABORT(), (tx) =>
      tx.query(
        "INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from) VALUES ($1, $2, $3::jsonb, $4)",
        [
          workspaceId,
          `${kind}:${value.id}`,
          JSON.stringify({ kind, value, ownerCreated: true }),
          new Date().toISOString(),
        ],
      ),
    ),
  );
  assert.equal(result.outcome, "committed");
}

async function seedScreenEdge(
  workspaceId: string,
  relationType: string,
  fromId: string | undefined,
  toId: string | undefined,
  evidence?: string,
) {
  assert.ok(fromId && toId);
  const id = await edgeId(relationType, fromId, toId);
  await storeScreenFact(workspaceId, "edge", {
    id,
    fromId,
    toId,
    relationType,
    active: true,
    ...(evidence === undefined ? {} : { evidence }),
  });
  return id;
}

async function seedGraphFixture(workspaceId: string, { kind, type }: SeedFact, args: string): Promise<string> {
  const { name, goal, description, identifier, ownerId, requiredRelations, fromId, toId, evidence, ...fields } =
    JSON.parse(args) as {
      name?: string;
      goal?: string;
      description?: string;
      identifier?: string;
      ownerId?: string;
      requiredRelations?: Record<string, string[]>;
      fromId?: string;
      toId?: string;
      evidence?: string;
    };
  if (kind === "edge") return seedScreenEdge(workspaceId, type, fromId, toId, evidence);
  const id = await entityId(type, [identifier ?? name ?? null, ownerId ?? null]);
  const value = {
    title: name,
    ...fields,
    id,
    entityType: type,
    version: 1,
    name,
    goal,
    description,
    identifier,
    evidence,
  };
  await storeScreenFact(workspaceId, kind, value);
  const links = Object.entries(requiredRelations ?? {}).flatMap(([relation, targets]) =>
    targets.map((target) => [relation, target] as const),
  );
  if (ownerId) links.push(["doc.use-case-system", ownerId]);
  for (const [relationType, target] of links) {
    const edge = { id: await edgeId(relationType, id, target), fromId: id, toId: target, relationType, active: true };
    await storeScreenFact(workspaceId, "edge", edge);
  }
  return id;
}

async function seedFixture(
  origin: string,
  cookie: string,
  { input, operation, saveId, fact }: ScreenFixture,
  ids: Map<string, string>,
  workspaceId: string,
) {
  const args = substituteIds(JSON.stringify(input), ids, (id) => JSON.stringify(id).slice(1, -1));
  if (fact) {
    assert.ok(workspaceId, "Create fixture workspace before seeding graph rows");
    const id = await seedGraphFixture(workspaceId, fact, args);
    if (saveId) ids.set(saveId, id);
    return workspaceId;
  }
  assert.ok(operation);
  const result = await callApp(origin, ["invoke", operation, args], cookie);
  assert.equal(result.status, 0, `${operation}: ${JSON.stringify(result.output)}`);
  if (operation === "workspace.create") return fixtureWorkspaceId(origin, cookie);
  if (saveId) {
    const output = result.output as { value?: { id?: string }; id?: string };
    const id = output.value?.id ?? output.id;
    assert.ok(id, `${operation} did not return a record ID`);
    ids.set(saveId, id);
  }
  return workspaceId;
}

async function fixtureWorkspaceId(origin: string, cookie: string): Promise<string> {
  const current = await callApp(origin, ["invoke", "workspace.current"], cookie);
  const workspace = current.output as { workspace?: { id?: string } };
  assert.ok(workspace.workspace?.id, "Fixture workspace unavailable");
  return workspace.workspace.id;
}

export async function seedScreens(origin: string, sourcePath: string, additional: readonly ScreenFixture[] = []) {
  const cookie = await loginCookie(origin);
  const ids = new Map<string, string>([["repo-root", sourcePath]]);
  let workspaceId = "";
  for (const fixture of [...fixtures, ...additional]) {
    workspaceId = await seedFixture(origin, cookie, fixture, ids, workspaceId);
  }
  await seedWorkflowRuns(origin, cookie, ids);
  return { cookie, ids };
}
