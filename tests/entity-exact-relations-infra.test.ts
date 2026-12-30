import assert from "node:assert/strict";
import test from "node:test";
import { allowsEntityRelation, allowsWorkspaceEntityRelation } from "../apps/madarch/src/entities.ts";
import { isEntityPublished, resolveGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import { describeRelationIndex } from "../packages/entity-runtime/src/schema.ts";
import { schema as ciJob } from "../plugins/entity/ci-job/src/schema.ts";
import { schema as ciWorkflow } from "../plugins/entity/ci-workflow/src/schema.ts";
import { schema as defect } from "../plugins/entity/defect/src/schema.ts";
import { schema as deployment } from "../plugins/entity/deployment/src/schema.ts";
import { schema as environment } from "../plugins/entity/environment/src/schema.ts";
import { schema as host } from "../plugins/entity/host/src/schema.ts";
import { schema as knownIssue } from "../plugins/entity/known-issue/src/schema.ts";
import { schema as release } from "../plugins/entity/release/src/schema.ts";
import { schema as reviewFinding } from "../plugins/entity/review-finding/src/schema.ts";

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
});

void test("one declaration supplies outgoing and inverse index with clean labels", () => {
  const index = describeRelationIndex([
    environment,
    host,
    deployment,
    release,
    ciWorkflow,
    ciJob,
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
  active.delete("host");
  assert.equal(allowsWorkspaceEntityRelation("hostedOn", "environment", "host", enabled), false);
});

void test("known-issue without status is not blocked at initial creation", () => {
  assert.equal(isEntityPublished(knownIssue, {}), false);
  assert.equal(resolveGroundingPolicy(knownIssue, {}).requiredRelations.length, 0);
  assert.equal(isEntityPublished(knownIssue, { status: "active" }), true);
  assert.equal(resolveGroundingPolicy(knownIssue, { status: "active" }).requiredRelations.length, 1);
});

void test("defect and review-finding have closed status dictionaries", () => {
  assert.deepEqual(defect.fields.status.values, ["open", "active", "in-progress", "resolved", "closed", "rejected"]);
  assert.deepEqual(reviewFinding.fields.status.values, ["open", "active", "resolved", "dismissed"]);
});
