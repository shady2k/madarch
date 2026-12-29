import assert from "node:assert/strict";
import fixtures from "../../design/doop-screen-fixtures.json";
import { callApp } from "../../test-support/app-server.ts";

type WorkflowRule = { workspaceId: string; principalId: string; ruleId: string; revision: string };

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
        const { workspaceId, ruleId, revision, principalId } = rule;
        const record = {
          workspaceId,
          ruleId,
          ruleRevision: revision,
          principalId,
          runId,
          name: ruleId,
          status,
          ...(status === "queued" ? { queuedAt: startedAt } : { startedAt }),
          ...(status === "completed" || status === "partial" ? { finishedAt: startedAt } : {}),
          ...(status === "partial" ? { error: "Dependency failed" } : {}),
          trigger: { kind: "manual" },
        };
        await tx.query(
          "INSERT INTO automation_runs (workspace_id, run_id, started_at, record) VALUES ($1, $2, $3, $4::jsonb)",
          [workspaceId, runId, startedAt, JSON.stringify(record)],
        );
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

export async function seedScreens(origin: string) {
  const cookie = await loginCookie(origin);
  const ids = new Map<string, string>([["repo-root", process.cwd()]]);
  for (const { input, operation, saveId } of fixtures) {
    const args = substituteIds(JSON.stringify(input), ids, (id) => JSON.stringify(id).slice(1, -1));
    const result = await callApp(origin, ["invoke", operation, args], cookie);
    assert.equal(result.status, 0, `${operation}: ${JSON.stringify(result.output)}`);
    if (saveId) {
      const output = result.output as { value?: { entity?: { id?: string }; id?: string } };
      const id = output.value?.entity?.id ?? output.value?.id;
      assert.ok(id, `${operation} did not return a record ID`);
      ids.set(saveId, id);
    }
  }
  await seedWorkflowRuns(origin, cookie, ids);
  return { cookie, ids };
}
