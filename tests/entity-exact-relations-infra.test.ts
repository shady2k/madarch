import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { allowsEntityRelation, allowsWorkspaceEntityRelation } from "../apps/madarch/src/entities.ts";
import { graph, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { isEntityPublished, resolveGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { describeRelationIndex } from "../packages/entity-runtime/src/schema.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { schema as ciJob } from "../plugins/entity/ci-job/src/schema.ts";
import { schema as ciWorkflow } from "../plugins/entity/ci-workflow/src/schema.ts";
import { schema as defect } from "../plugins/entity/defect/src/schema.ts";
import { schema as deployment } from "../plugins/entity/deployment/src/schema.ts";
import { schema as environment } from "../plugins/entity/environment/src/schema.ts";
import { schema as host } from "../plugins/entity/host/src/schema.ts";
import { schema as incident } from "../plugins/entity/incident/src/schema.ts";
import { createEntityKnownIssue, entityKnownIssue } from "../plugins/entity/known-issue/src/index.ts";
import { schema as knownIssue } from "../plugins/entity/known-issue/src/schema.ts";
import { createEntityProduct, entityProduct } from "../plugins/entity/product/src/index.ts";
import { schema as release } from "../plugins/entity/release/src/schema.ts";
import { schema as reviewFinding } from "../plugins/entity/review-finding/src/schema.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

function assertCleanInverseLabels(
  name: string,
  locales: Readonly<Record<"en" | "ru", Readonly<Record<string, string>>>>,
): void {
  for (const loc of ["en", "ru"] as const) {
    const inverseEntries = Object.entries(locales[loc]).filter(([key]) => key.endsWith(":inverse"));
    for (const [key, value] of inverseEntries) {
      assert.equal(
        value.startsWith("Incoming:") || value.startsWith("Входящая:"),
        false,
        `${name}.${loc}.${key} still has placeholder inverse label: ${value}`,
      );
    }
  }
}

async function bootKnownIssueKernel() {
  const resolveScope = (ctx: OperationContext) => ({
    graphId: ctx.workspaceId,
    subject: ctx.principal.id,
    revision: ctx.revision,
  });
  const providers = [
    { token: entityKnownIssue, owner: "known-issue", prefix: "known-issue" },
    { token: entityProduct, owner: "product", prefix: "product" },
  ];
  const plugins = [createEntityKnownIssue({ resolveScope }), createEntityProduct({ resolveScope })];
  const hostApi = createTestHost("alice", "ki-e2e", [
    "known-issue.read",
    "known-issue.write",
    "product.read",
    "product.write",
  ]);
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraph().plugin,
      ...plugins,
      createOperations({ validator: createContractValidator(), host: hostApi, providers }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  return kernel;
}

void test("infra and delivery exact relations allow only declared triples", () => {
  assert.equal(allowsEntityRelation("hostedOn", "environment", "host"), true);
  assert.equal(allowsEntityRelation("hostedOn", "host", "environment"), false);
  assert.equal(allowsEntityRelation("hostedOn", "environment", "environment"), false);
  assert.equal(allowsEntityRelation("deployedTo", "deployment", "environment"), true);
  assert.equal(allowsEntityRelation("deployedTo", "environment", "deployment"), false);
  assert.equal(allowsEntityRelation("deploysRelease", "deployment", "release"), true);
  assert.equal(allowsEntityRelation("deploysRelease", "release", "deployment"), false);
  assert.equal(allowsEntityRelation("deploysCommit", "deployment", "commit"), true);
  assert.equal(allowsEntityRelation("ops.release-repository", "release", "repository"), true);
  assert.equal(allowsEntityRelation("ops.release-repository", "repository", "release"), false);
  assert.equal(allowsEntityRelation("code.ci-workflow-repository", "ci-workflow", "repository"), true);
  assert.equal(allowsEntityRelation("code.ci-job-workflow", "ci-job", "ci-workflow"), true);
  assert.equal(allowsEntityRelation("code.ci-job-workflow", "ci-workflow", "ci-job"), false);
  assert.equal(allowsEntityRelation("known-issue-scope", "known-issue", "product"), true);
  assert.equal(allowsEntityRelation("known-issue-scope", "known-issue", "software-system"), true);
  assert.equal(allowsEntityRelation("known-issue-scope", "known-issue", "host"), false);
  assert.equal(allowsEntityRelation("targets", "review-finding", "pull-request"), true);
  assert.equal(allowsEntityRelation("targets", "review-finding", "design-frame"), true);
  assert.equal(allowsEntityRelation("targets", "review-finding", "screen"), true);
  assert.equal(allowsEntityRelation("targets", "review-finding", "file"), true);
  assert.equal(allowsEntityRelation("targets", "review-finding", "host"), false);
});

void test("incident enforces exact triples on shared hasPart/affects without breaking legacy peers", () => {
  const active = new Set(["incident", "release", "host", "defect", "document", "section"]);
  const enabled = (id: string) => active.has(id);
  assert.equal(allowsWorkspaceEntityRelation("affects", "incident", "release", enabled), true);
  assert.equal(allowsWorkspaceEntityRelation("hasPart", "incident", "host", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("hasPart", "incident", "defect", enabled), true);
  assert.equal(allowsWorkspaceEntityRelation("hasPart", "document", "section", enabled), true);
  active.delete("host");
  assert.equal(allowsWorkspaceEntityRelation("hasPart", "incident", "host", enabled), false);
  active.delete("release");
  assert.equal(allowsWorkspaceEntityRelation("affects", "incident", "release", enabled), false);
});

void test("duplicate host edges and generic CI overlap are removed", () => {
  assert.equal(environment.relations.out.includes("hasHost" as never), false);
  assert.equal(environment.relations.in.includes("hosts" as never), false);
  assert.equal(environment.relations.in.includes("hasHost" as never), false);
  assert.equal(host.relations.out.includes("hosts" as never), false);
  assert.equal(host.relations.out.includes("hasHost" as never), false);
  assert.equal(host.relations.in.includes("hasHost" as never), false);
  assert.equal(ciWorkflow.relations.out.includes("hasPart" as never), false);
  assert.equal(ciJob.relations.out.includes("partOf" as never), false);
  assert.equal(ciJob.relations.in.includes("hasPart" as never), false);
  const enabled = () => true;
  assert.equal(allowsWorkspaceEntityRelation("hasPart", "ci-workflow", "ci-job", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("partOf", "ci-job", "ci-workflow", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("hasHost", "environment", "host", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("hasHost", "host", "environment", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("hosts", "host", "environment", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("affects", "incident", "requirement", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("hasPart", "document", "section", enabled), true);
});

void test("one declaration supplies outgoing and inverse index with clean labels", () => {
  const index = describeRelationIndex([
    environment,
    host,
    deployment,
    release,
    ciWorkflow,
    ciJob,
    incident,
    knownIssue,
    reviewFinding,
  ]);
  const hosted = index.inverse.get("host")?.find(({ relation }) => relation === "hostedOn");
  assert.ok(hosted?.labels);
  assert.equal(hosted.from, "environment");
  assert.equal(hosted.labels.en[1], "Hosts");
  assert.equal(hosted.labels.ru[1], "Размещает");
  assert.equal(
    hosted,
    index.outgoing.get("environment")?.find(({ relation }) => relation === "hostedOn"),
  );
  assertCleanInverseLabels("environment", environment.locales);
  assertCleanInverseLabels("host", host.locales);
  assertCleanInverseLabels("deployment", deployment.locales);
});

void test("exact infra relations follow workspace enablement", () => {
  const active = new Set(["environment", "host"]);
  const enabled = (id: string) => active.has(id);
  assert.equal(allowsWorkspaceEntityRelation("hostedOn", "environment", "host", enabled), true);
  assert.equal(allowsWorkspaceEntityRelation("hostedOn", "environment", undefined, enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("hostedOn", undefined, "host", enabled), false);
  assert.equal(allowsWorkspaceEntityRelation("custom-relation", "environment", undefined, enabled), false);
  assert.equal(allowsWorkspaceEntityRelation(undefined, "environment", "host", enabled), true);
  active.delete("host");
  assert.equal(allowsWorkspaceEntityRelation("hostedOn", "environment", "host", enabled), false);
});

void test("known-issue can be created without status, linked to scope, published, and used as source", async () => {
  assert.equal(isEntityPublished(knownIssue, {}), false);
  assert.equal(resolveGroundingPolicy(knownIssue, {}).requiredRelations.length, 0);
  const kernel = await bootKnownIssueKernel();

  const call = entityRegressionCalls(kernel);
  try {
    const created = await call(entityRegressionOps.writeEntity("known-issue.create"), {
      requestId: "ki-c1",
      name: "Cold start",
      symptom: "Slow startup",
    });
    assert.ok(created.value);
    const kiId = created.value.entity.id;
    assert.equal(isEntityPublished(knownIssue, created.value.entity), false);
    const prod = await call(entityRegressionOps.writeEntity("product.create"), { requestId: "p-c1", name: "Core" });
    assert.ok(prod.value);
    assert.equal(resolveGroundingPolicy(knownIssue, { status: "active" }).requiredRelations.length, 1);
    const linked = await call(entityRegressionOps.outcome("known-issue.relation.link"), {
      requestId: "ki-l1",
      relationType: "known-issue-scope",
      fromId: kiId,
      toId: prod.value.entity.id,
      evidence: "test",
    });
    assert.equal(linked.outcome, "committed");
    const published = await call(entityRegressionOps.writeEntity("known-issue.update"), {
      requestId: "ki-u-ok",
      id: kiId,
      patch: { status: "active" },
    });
    assert.ok(published.value);
    assert.equal(isEntityPublished(knownIssue, published.value.entity), true);
  } finally {
    await kernel.stop();
  }
});

void test("defect and review-finding have closed status dictionaries", () => {
  assert.deepEqual(defect.fields.status.values, ["open", "active", "in-progress", "resolved", "closed", "rejected"]);
  assert.deepEqual(reviewFinding.fields.status.values, ["open", "active", "resolved", "dismissed"]);
});
