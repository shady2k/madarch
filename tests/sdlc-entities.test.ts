import { z } from "zod";
import {
  defineEntityTestOperation,
  entityTestOperations,
  type EntityCall,
} from "../test-support/entity-test-operations.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import * as ac from "../plugins/entity/acceptance-criterion/src/index.ts";
import * as ciJob from "../plugins/entity/ci-job/src/index.ts";
import * as ciWf from "../plugins/entity/ci-workflow/src/index.ts";
import * as commit from "../plugins/entity/commit/src/index.ts";
import * as defect from "../plugins/entity/defect/src/index.ts";
import * as file from "../plugins/entity/file/src/index.ts";
import * as incident from "../plugins/entity/incident/src/index.ts";
import * as ki from "../plugins/entity/known-issue/src/index.ts";
import * as release from "../plugins/entity/release/src/index.ts";
import * as repo from "../plugins/entity/repository/src/index.ts";
import * as requirement from "../plugins/entity/requirement/src/index.ts";
import * as tc from "../plugins/entity/test-case/src/index.ts";
import * as tr from "../plugins/entity/test-result/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

type Entry = readonly [string, typeof commit.entityCommit, typeof commit.createEntityCommit, GraphRow, boolean?];
const outgoingReply = z.object({ outgoing: z.array(z.object({ relationType: z.string(), toId: z.string() })) });
const getEntity = (prefix: string) => defineEntityTestOperation(`${prefix}.get`, outgoingReply);
const acceptanceUnlink = defineEntityTestOperation("acceptance-criterion.relation.unlink", graphRow);

const TS = "2026-12-22T17:00:00.000Z";
const PLUGINS: readonly Entry[] = [
  [
    "acceptance-criterion",
    ac.entityAcceptanceCriterion,
    ac.createEntityAcceptanceCriterion,
    { identifier: "AC-1", statement: "HTTP 200" },
  ],
  [
    "commit",
    commit.entityCommit,
    commit.createEntityCommit,
    { hash: "abc123def456", commitSubject: "Add SDLC", author_offset_min: 180 },
  ],
  ["test-case", tc.entityTestCase, tc.createEntityTestCase, { name: "boots", test_kind: "unit", skipped: false }, true],
  [
    "test-result",
    tr.entityTestResult,
    tr.createEntityTestResult,
    { executedAt: TS, outcome: "passed", duration: 42 },
    true,
  ],
  ["defect", defect.entityDefect, defect.createEntityDefect, { name: "Bad page", severity: "high", queue_position: 1 }],
  ["release", release.entityRelease, release.createEntityRelease, { name: "v1.0.0", notes: "First", released_at: TS }],
  ["ci-workflow", ciWf.entityCiWorkflow, ciWf.createEntityCiWorkflow, { path: ".github/ci.yml", on: ["push"] }, true],
  [
    "ci-job",
    ciJob.entityCiJob,
    ciJob.createEntityCiJob,
    { name: "check", steps: ["bun test"], uses: ["checkout@v4"] },
    true,
  ],
  [
    "incident",
    incident.entityIncident,
    incident.createEntityIncident,
    { name: "Outage", severity: "sev1", summary: "Timeouts" },
  ],
  [
    "known-issue",
    ki.entityKnownIssue,
    ki.createEntityKnownIssue,
    { name: "Stale cache", symptom: "Old rows", issueCommand: "clear" },
  ],
];
const OWNERS: readonly Entry[] = [
  ["repository", repo.entityRepository, repo.createEntityRepository, { name: "madarch" }],
  ["file", file.entityFile, file.createEntityFile, { path: "tests/sample.test.ts" }, true],
];
const requirementTarget = { identifier: "REQ-1", statement: "Acceptable work product" };
const REQUIRED_TARGETS: readonly Entry[] = [
  ["requirement", requirement.entityRequirement, requirement.createEntityRequirement, requirementTarget],
];

const scope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  revision: ctx.revision,
  subject: ctx.principal.id,
});

async function bootSubset(entries: readonly Entry[]) {
  const harness = createMemoryGraph();
  const providers = entries.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const entityPlugins = entries.map(([, , fn]) => fn({ resolveScope: scope }));
  const perms = entries.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("owner:sdlc-entities", "sdlc-entities", perms);
  const grants = {
    "memory-graph": { read: [], provide: [graph] },
    operations: { read: providers.map((p) => p.token), provide: [operations] },
    ...Object.fromEntries(
      entityPlugins.map(({ manifest }) => [manifest.id, { read: [graph], provide: manifest.provides }]),
    ),
  };
  const kernel = createKernel({
    plugins: [
      harness.plugin,
      ...entityPlugins,
      createOperations({ validator: createContractValidator(), host, providers }),
    ],
    grants,
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  const call: EntityCall = (operation, input) => kernel.use(operations, (api) => operation.call(api, input));
  return { kernel, call };
}

async function createEntity(call: EntityCall, prefix: string, fields: GraphRow, requestId: string) {
  const res = await call(entityTestOperations(prefix).create, {
    requestId,
    ...fields,
  });
  assert.equal(res.outcome, "committed");
  return res.value.entity.id;
}

async function verifyIsolated(entry: Entry): Promise<void> {
  const [prefix, , , sample, needsOwner] = entry;
  const dependencies = prefix === "acceptance-criterion" ? REQUIRED_TARGETS : [];
  const env = await bootSubset([...dependencies, entry]);
  try {
    const schema = await env.call(entityTestOperations(prefix).schema, {});
    assert.equal(schema.entityType, prefix);
    const expectedPrefixes: Readonly<Record<string, string>> = {
      "acceptance-criterion": "AC",
      defect: "DEF",
      incident: "INC",
      requirement: "FR",
    };
    assert.equal(schema.idPrefix, expectedPrefixes[prefix]);
    assert.deepEqual(Object.keys(schema.locales.en).sort(), Object.keys(schema.locales.ru).sort());
    assert.equal((await env.call(entityTestOperations(prefix).list, {})).total, 0);
    const targetId =
      prefix === "acceptance-criterion"
        ? await createEntity(env.call, "requirement", requirementTarget, `iso-target-${prefix}`)
        : undefined;
    const fields = targetId ? { ...sample, requiredRelations: { verifies: [targetId] } } : sample;
    if (needsOwner)
      await assert.rejects(() =>
        env.call(entityTestOperations(prefix).create, { requestId: `iso-${prefix}`, ...fields }),
      );
    else {
      assert.ok((await createEntity(env.call, prefix, fields, `iso-${prefix}`)).startsWith(`${prefix}-`));
      assert.equal((await env.call(entityTestOperations(prefix).list, {})).total, 1);
    }
  } finally {
    await env.kernel.stop();
  }
}

type Ctx = {
  call: EntityCall;
  mk: (p: string, f: GraphRow) => Promise<string>;
  ln: (p: string, rel: string, fromId: string, toId: string) => Promise<GraphRow>;
};

async function verifyOwnedLinks({ call, mk, ln }: Ctx): Promise<void> {
  const repoId = await mk("repository", { name: "madarch" });
  const fileId = await mk("file", { path: "tests/app.test.ts", ownerId: repoId });
  const tcId = await mk("test-case", { name: "handles", skipped: false, ownerId: fileId });
  const trId = await mk("test-result", { executedAt: TS, outcome: "passed", duration: 15, ownerId: tcId });
  const wfId = await mk("ci-workflow", { path: ".github/ci.yml", name: "CI", on: ["push"], ownerId: repoId });
  const jobId = await mk("ci-job", { name: "lint", steps: ["bun test"], uses: ["checkout@v4"], ownerId: wfId });
  for (const [p, rel, fromId, toId] of [
    ["test-case", "code.test-case-file", tcId, fileId],
    ["test-result", "test-result-test", trId, tcId],
    ["test-case", "test-result-test", trId, tcId],
    ["ci-workflow", "code.ci-workflow-repository", wfId, repoId],
    ["ci-job", "code.ci-job-workflow", jobId, wfId],
    ["ci-workflow", "code.ci-job-workflow", jobId, wfId],
  ] as const) {
    await assert.rejects(() => ln(p, rel, fromId, toId));
  }
  const out = async (p: string, id: string) =>
    (await call(getEntity(p), { id })).outgoing.map((e) => [e.relationType, e.toId]);
  assert.deepEqual(await out("test-result", trId), [["test-result-test", tcId]]);
  assert.deepEqual(await out("ci-job", jobId), [["code.ci-job-workflow", wfId]]);
}

async function verifyAcceptanceCriterion({ call, mk }: Ctx): Promise<void> {
  const reqId = await mk("requirement", { identifier: "REQ-AC-1", statement: "Fast list" });
  const defId = await mk("defect", { name: "Slow list", severity: "high" });
  await assert.rejects(() => mk("acceptance-criterion", { identifier: "AC-missing", statement: "No verifies target" }));
  await assert.rejects(() =>
    mk("acceptance-criterion", {
      identifier: "AC-wrong",
      statement: "Wrong target",
      requiredRelations: { verifies: [defId] },
    }),
  );
  const acId = await mk("acceptance-criterion", {
    identifier: "AC-1",
    statement: "Fast",
    requiredRelations: { verifies: [reqId] },
  });
  const reqB = await mk("requirement", { identifier: "REQ-AC-2", statement: "Another requirement" });
  const acB = await mk("acceptance-criterion", {
    identifier: "AC-2",
    statement: "Another criterion",
    requiredRelations: { verifies: [reqB] },
  });
  await assert.rejects(
    () =>
      call(acceptanceUnlink, {
        requestId: "unlink-last-verifies",
        relationType: "verifies",
        fromId: acB,
        toId: reqB,
      }),
    /must be set through create\/upsert/,
  );
  const out = (await call(getEntity("acceptance-criterion"), { id: acId })).outgoing.map((e) => [
    e.relationType,
    e.toId,
  ]);
  assert.deepEqual(out, [["verifies", reqId]]);
}

async function verifyPeerLinks({ call, mk, ln }: Ctx): Promise<void> {
  const defId = await mk("defect", { name: "Slow list", severity: "high" });
  const defB = await mk("defect", { name: "Missing index", severity: "high" });
  const relId = await mk("release", { name: "v1.0.0", notes: "First" });
  const commitId = await mk("commit", { hash: "deadbeef01", commitSubject: "Fix index" });
  const incId = await mk("incident", { name: "Latency", severity: "sev2" });
  const kiId = await mk("known-issue", { name: "Cold start", symptom: "Slow", issueCommand: "clear" });
  await ln("defect", "work.depends-on", defId, defB);
  await ln("release", "contains", relId, commitId);
  await ln("incident", "affects", incId, relId);
  await ln("known-issue", "documents", kiId, defId);
  const out = async (p: string, id: string) =>
    (await call(getEntity(p), { id })).outgoing.map((e) => [e.relationType, e.toId]);
  assert.deepEqual(await out("release", relId), [["contains", commitId]]);
  assert.deepEqual(await out("defect", defId), [["work.depends-on", defB]]);
}

function makeCtx(call: EntityCall): Ctx {
  let seq = 0;
  const rid = (tag: string) => `${tag}-${String(++seq)}`;
  return {
    call,
    mk: (p, f) => createEntity(call, p, f, rid(p)),
    ln: (p, relationType, fromId, toId) =>
      call(entityTestOperations(p).link, { requestId: rid("l"), relationType, fromId, toId, evidence: "test" }),
  };
}

void it("boots each of the 10 SDLC entity plugins in isolation", async () => {
  for (const entry of PLUGINS) await verifyIsolated(entry);
  const env = await bootSubset(PLUGINS);
  try {
    const ids = new Set<string>();
    for (const [prefix] of PLUGINS) {
      const { idPrefix } = await env.call(entityTestOperations(prefix).schema, {});
      if (idPrefix === undefined) continue;
      assert.match(idPrefix, /^[A-Z][A-Z0-9]*$/);
      assert.ok(!ids.has(idPrefix), `Duplicate idPrefix: ${idPrefix}`);
      ids.add(idPrefix);
    }
    assert.deepEqual([...ids].sort(), ["AC", "DEF", "INC"]);
  } finally {
    await env.kernel.stop();
  }
});

void it("links test cases, test results, CI workflows, CI jobs, and SDLC records", async () => {
  const env = await bootSubset([...OWNERS, ...REQUIRED_TARGETS, ...PLUGINS]);
  try {
    const ctx = makeCtx(env.call);
    await verifyOwnedLinks(ctx);
    await verifyPeerLinks(ctx);
  } finally {
    await env.kernel.stop();
  }
});

void it("requires an allowed verifies target and rejects removing the last link", async () => {
  const env = await bootSubset([...REQUIRED_TARGETS, ...PLUGINS]);
  try {
    await verifyAcceptanceCriterion(makeCtx(env.call));
  } finally {
    await env.kernel.stop();
  }
});
