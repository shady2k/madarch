import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, type Graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityId, entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { edgeId } from "../packages/entity-runtime/src/identity.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityFeature, entityFeature } from "../plugins/entity/feature/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityGoal, entityGoal } from "../plugins/entity/goal/src/index.ts";
import { createEntityProduct, entityProduct } from "../plugins/entity/product/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityRuntimeScenario, entityRuntimeScenario } from "../plugins/entity/runtime-scenario/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { addAuthors, type BuildCtx } from "../plugins/fill/repo/src/code.ts";
import type { FillEntityIntent, FillIntent, FillRelationIntent } from "../packages/contracts/fill/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

const SCOPE = { graphId: "presentation", revision: "r1", subject: "owner" };

type OpsApi = { invoke: (op: string, input: Record<string, unknown>) => Promise<unknown> };
type RelRes = { outcome: string; value: { relation: { id: string; active: boolean }; unchanged: boolean } };
type CreateRes = { outcome: string; value: { entity: { id: string } } };

async function withKernel(
  defs: readonly { prefix: string; token: ServiceToken<unknown>; create: () => Plugin }[],
  fn: (api: OpsApi, backend: Graph) => Promise<void>,
) {
  const plugins = defs.map((d) => d.create());
  const providers = defs.map((d) => ({
    prefix: d.prefix,
    owner: d.prefix,
    token: d.token as typeof entityProduct,
  }));
  const scopes = defs.flatMap((d) => [`${d.prefix}.read`, `${d.prefix}.write`]);
  const host = createTestHost("owner", "presentation", scopes);
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraph(SCOPE.graphId).plugin,
      ...plugins,
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: defs.map((d) => d.token), provide: [operations] },
      ...Object.fromEntries(plugins.map((p) => [p.manifest.id, { read: [graph], provide: p.manifest.provides }])),
    },
  });
  await kernel.start();
  try {
    await kernel.use(operations, async (api) => {
      await kernel.use(graph, async (backend) => {
        await fn(api, backend);
      });
    });
  } finally {
    await kernel.stop();
  }
}

async function assertRoundTrip(
  api: OpsApi,
  leftOp: string,
  rightOp: string,
  relationType: string,
  fromId: string,
  toId: string,
  label: string,
) {
  const r1 = (await api.invoke(`${leftOp}.link`, {
    requestId: `${label}-l1`,
    relationType,
    fromId,
    toId,
  })) as RelRes;
  assert.equal(r1.outcome, "committed");
  assert.equal(r1.value.unchanged, false);

  const r2 = (await api.invoke(`${rightOp}.link`, {
    requestId: `${label}-r1`,
    relationType,
    fromId,
    toId,
  })) as RelRes;
  assert.equal(r2.outcome, "committed");
  assert.equal(r2.value.relation.id, r1.value.relation.id, `${label}: both ends must compute the same edge id`);
  assert.equal(r2.value.unchanged, true, `${label}: re-linking from inverse end must be idempotent`);

  const u1 = (await api.invoke(`${rightOp}.unlink`, {
    requestId: `${label}-ru1`,
    relationType,
    fromId,
    toId,
  })) as RelRes;
  assert.equal(u1.value.relation.id, r1.value.relation.id);
  assert.equal(u1.value.relation.active, false);

  const r3 = (await api.invoke(`${rightOp}.link`, {
    requestId: `${label}-r2`,
    relationType,
    fromId,
    toId,
  })) as RelRes;
  assert.equal(r3.value.relation.id, r1.value.relation.id);
  assert.equal(r3.value.relation.active, true);

  const u2 = (await api.invoke(`${leftOp}.unlink`, {
    requestId: `${label}-lu1`,
    relationType,
    fromId,
    toId,
  })) as RelRes;
  assert.equal(u2.value.relation.id, r1.value.relation.id);
  assert.equal(u2.value.relation.active, false);
}

void it("ALX-5582: commit re-import preserves legacy unscoped id, emits one repo edge, and keeps commit -> file", async () => {
  const sha = "abc123def456";
  const legacyCommitId = await entityId("commit", [sha, null]);

  const intents: FillIntent[] = [];
  const ctx: BuildCtx = {
    kinds: {
      repository: "code.repository",
      directory: "code.directory",
      file: "code.file",
      module: "code.module",
      symbol: "code.symbol",
      account: "account",
      commit: "code.commit",
    },
    relations: {
      moduleFolder: "code.module-folder",
      contains: "contains",
      imports: "imports",
      authoredBy: "authoredBy",
      commit: "commit",
    },
    meta: {
      name: "madarch",
      commitSha: sha,
      url: "https://github.com/shady2k/madarch",
      defaultBranch: "main",
      files: [],
      commits: [
        {
          sha,
          subject: "Initial commit",
          name: "Dev",
          email: "dev@example.com",
          authorDate: "2026-12-27T10:00:00Z",
          files: ["src/index.ts"],
        },
      ],
    },
    repoRef: "code.repository:madarch",
    fileSet: new Set(["src/index.ts"]),
    resolveImport: () => undefined,
    fileRefs: new Map([["src/index.ts", "code.file:madarch:src/index.ts"]]),
    validFrom: "2026-12-27T10:00:00Z",
    verifiedAt: "2026-12-27T10:00:00Z",
    intents,
    seenRelations: new Set(),
  };

  addAuthors(ctx);

  const commitEntity = intents.find(
    (i): i is FillEntityIntent => i.intent === "entity" && i.entityKind === "code.commit",
  );
  assert.ok(commitEntity, "addAuthors must emit a commit entity intent");
  assert.equal(commitEntity.ownerRef, "code.repository:madarch");

  const commitRels = intents.filter(
    (i): i is FillRelationIntent => i.intent === "relation" && i.relationType === "commit",
  );
  assert.equal(commitRels.length, 1, "addAuthors must not emit a duplicate commit -> repository relation");
  assert.equal(commitRels[0]?.toRef, "code.file:madarch:src/index.ts");

  await withKernel(
    [
      { prefix: "repository", token: entityRepository, create: () => createEntityRepository({ resolveScope }) },
      { prefix: "file", token: entityFile, create: () => createEntityFile({ resolveScope }) },
      { prefix: "commit", token: entityCommit, create: () => createEntityCommit({ resolveScope }) },
    ],
    async (api, backend) => {
      const repo = (await api.invoke("repository.create", {
        requestId: "repo-1",
        name: "madarch",
      })) as CreateRes;
      const repoId = repo.value.entity.id;
      const file = (await api.invoke("file.create", {
        requestId: "file-1",
        ownerId: repoId,
        path: "src/index.ts",
      })) as CreateRes;
      const fileId = file.value.entity.id;

      const legacyRepoEdgeId = await edgeId("commit", legacyCommitId, repoId);
      const legacyFileEdgeId = await edgeId("commit", legacyCommitId, fileId);

      // Seed a legacy commit node plus its old commit -> repository and commit -> file edges
      const oldCommit = await backend.apply(
        SCOPE,
        "seed-old-commit",
        [
          {
            kind: "node",
            value: {
              id: legacyCommitId,
              entityType: "commit",
              hash: sha,
              commitSubject: "Old subject",
              author_date: "2026-12-27T10:00:00Z",
              title: sha,
              version: 1,
              createdAt: "2026-12-27T10:00:00Z",
              updatedAt: "2026-12-27T10:00:00Z",
              createdBy: "owner",
              updatedBy: "owner",
            },
          },
          {
            kind: "edge",
            value: {
              id: legacyRepoEdgeId,
              relationType: "commit",
              fromId: legacyCommitId,
              toId: repoId,
              active: true,
              version: 1,
              createdAt: "2026-12-27T10:00:00Z",
              updatedAt: "2026-12-27T10:00:00Z",
              createdBy: "owner",
              updatedBy: "owner",
            },
          },
          {
            kind: "edge",
            value: {
              id: legacyFileEdgeId,
              relationType: "commit",
              fromId: legacyCommitId,
              toId: fileId,
              active: true,
              version: 1,
              createdAt: "2026-12-27T10:00:00Z",
              updatedAt: "2026-12-27T10:00:00Z",
              createdBy: "owner",
              updatedBy: "owner",
            },
          },
        ],
        new AbortController().signal,
      );
      assert.equal(oldCommit.outcome, "committed");

      // Re-import commit WITH ownerId
      const upserted = (await api.invoke("commit.upsert", {
        requestId: "commit-reimport",
        ownerId: repoId,
        hash: sha,
        commitSubject: "Updated subject",
        author_date: "2026-12-27T10:00:00Z",
      })) as CreateRes;
      assert.equal(upserted.value.entity.id, legacyCommitId, "commit id must match legacy [sha, null] id");

      const expectedRepoEdgeId = await edgeId("code.commit-repository", legacyCommitId, repoId);
      const fetched = (await api.invoke("commit.get", { id: legacyCommitId })) as {
        entity: { id: string; commitSubject: string };
        outgoing: readonly { id: string; relationType: string; fromId: string; toId: string; active: boolean }[];
      };
      assert.equal(fetched.entity.id, legacyCommitId);
      assert.equal(fetched.entity.commitSubject, "Updated subject");
      const activeRepoEdges = fetched.outgoing.filter((e) => e.active && e.toId === repoId);
      assert.equal(activeRepoEdges.length, 1, "must have exactly one active edge between commit and repository");
      assert.equal(activeRepoEdges[0]?.id, expectedRepoEdgeId);
      assert.equal(activeRepoEdges[0]?.relationType, "code.commit-repository");
      const activeFileEdges = fetched.outgoing.filter((e) => e.active && e.toId === fileId);
      assert.equal(activeFileEdges.length, 1, "commit -> file edge must remain active");
      assert.equal(activeFileEdges[0]?.id, legacyFileEdgeId);

      const snap = await backend.read(SCOPE, { limit: 100 }, new AbortController().signal);
      const items = snap.items as readonly { kind: string; value: Record<string, unknown> }[];
      const commits = items.filter((i) => i.kind === "node" && i.value["entityType"] === "commit");
      assert.equal(commits.length, 1, "re-import must not duplicate commit nodes");
      const legacyRepoEdge = items.find((i) => i.kind === "edge" && i.value["id"] === legacyRepoEdgeId);
      assert.equal(legacyRepoEdge?.value["active"], false, "legacy commit -> repository edge must be deactivated");
    },
  );
});

void it("ALX-5582: optional unscoped keyEdges allow link/unlink from both ends and preserve unscoped ids", async () => {
  await withKernel(
    [
      { prefix: "product", token: entityProduct, create: () => createEntityProduct({ resolveScope }) },
      { prefix: "goal", token: entityGoal, create: () => createEntityGoal({ resolveScope }) },
      { prefix: "feature", token: entityFeature, create: () => createEntityFeature({ resolveScope }) },
      {
        prefix: "software-system",
        token: entitySoftwareSystem,
        create: () => createEntitySoftwareSystem({ resolveScope }),
      },
    ],
    async (api) => {
      const prod = (await api.invoke("product.create", { requestId: "p1", name: "Madarch" })) as CreateRes;
      const goal = (await api.invoke("goal.create", { requestId: "g1", name: "Ship v2" })) as CreateRes;
      const feat = (await api.invoke("feature.create", { requestId: "f1", name: "DAG" })) as CreateRes;
      const sys = (await api.invoke("software-system.create", { requestId: "s1", name: "Core" })) as CreateRes;

      assert.equal(goal.value.entity.id, await entityId("goal", ["GOAL-001", null]));
      assert.equal(feat.value.entity.id, await entityId("feature", ["FEAT-001", null]));
      assert.equal(sys.value.entity.id, await entityId("software-system", ["Core", null]));

      await assertRoundTrip(
        api,
        "product.relation",
        "goal.relation",
        "hasGoal",
        prod.value.entity.id,
        goal.value.entity.id,
        "hasGoal",
      );
      await assertRoundTrip(
        api,
        "feature.relation",
        "goal.relation",
        "delivers",
        feat.value.entity.id,
        goal.value.entity.id,
        "delivers",
      );
      await assertRoundTrip(
        api,
        "product.relation",
        "software-system.relation",
        "hasSystem",
        prod.value.entity.id,
        sys.value.entity.id,
        "hasSystem",
      );
    },
  );
});

void it("ALX-5582: implements and doc.adr-system compute matching edge ids from both ends", async () => {
  await withKernel(
    [
      { prefix: "feature", token: entityFeature, create: () => createEntityFeature({ resolveScope }) },
      { prefix: "requirement", token: entityRequirement, create: () => createEntityRequirement({ resolveScope }) },
      { prefix: "use-case", token: entityUseCase, create: () => createEntityUseCase({ resolveScope }) },
      { prefix: "adr", token: entityAdr, create: () => createEntityAdr({ resolveScope }) },
      {
        prefix: "software-system",
        token: entitySoftwareSystem,
        create: () => createEntitySoftwareSystem({ resolveScope }),
      },
    ],
    async (api) => {
      const sys = (await api.invoke("software-system.create", { requestId: "s1", name: "Core" })) as CreateRes;
      const feat = (await api.invoke("feature.create", { requestId: "f1", name: "DAG" })) as CreateRes;
      const req = (await api.invoke("requirement.create", {
        requestId: "r1",
        statement: "Maintain DAG",
      })) as CreateRes;
      const uc = (await api.invoke("use-case.create", {
        requestId: "u1",
        ownerId: sys.value.entity.id,
        name: "Link feature",
        goal: "Connect feature to UC",
        participants: JSON.stringify([{ id: "actor", label: "User", targetRef: sys.value.entity.id }]),
      })) as CreateRes;
      const adr = (await api.invoke("adr.create", {
        requestId: "a1",
        title: "Use DAG",
        context: "Need DAG links",
        decision: "Keep software-system edge",
        status: "accepted",
      })) as CreateRes;

      await assertRoundTrip(
        api,
        "feature.relation",
        "requirement.relation",
        "implements",
        feat.value.entity.id,
        req.value.entity.id,
        "feat-req",
      );
      await assertRoundTrip(
        api,
        "feature.relation",
        "use-case.relation",
        "implements",
        feat.value.entity.id,
        uc.value.entity.id,
        "feat-uc",
      );
      await assertRoundTrip(
        api,
        "adr.relation",
        "software-system.relation",
        "doc.adr-system",
        adr.value.entity.id,
        sys.value.entity.id,
        "adr-sys",
      );
    },
  );
});

void it("ALX-5582: legacy hash-id task -> feature implements edge stays idempotent and unlinkable from both ends", async () => {
  await withKernel(
    [
      { prefix: "task", token: entityTask, create: () => createEntityTask({ resolveScope }) },
      { prefix: "feature", token: entityFeature, create: () => createEntityFeature({ resolveScope }) },
    ],
    async (api, backend) => {
      const task = (await api.invoke("task.create", {
        requestId: "t1",
        title: "Implement DAG",
        causeId: "fixture-cause",
      })) as CreateRes;
      const feat = (await api.invoke("feature.create", {
        requestId: "f1",
        name: "DAG",
      })) as CreateRes;
      const taskId = task.value.entity.id;
      const featId = feat.value.entity.id;
      const legacyHashEdgeId = await edgeId("implements", taskId, featId);

      // Seed an active edge written under the pre-PR feature.relation.link hash-ID contract
      const seeded = await backend.apply(
        SCOPE,
        "seed-legacy-task-feat",
        [
          {
            kind: "edge",
            value: {
              id: legacyHashEdgeId,
              relationType: "implements",
              fromId: taskId,
              toId: featId,
              active: true,
              evidence: null,
              version: 1,
              createdAt: "2026-12-27T10:00:00Z",
              updatedAt: "2026-12-27T10:00:00Z",
              createdBy: "owner",
              updatedBy: "owner",
            },
          },
        ],
        new AbortController().signal,
      );
      assert.equal(seeded.outcome, "committed");

      // Re-linking from both ends must be idempotent and keep the existing edge id
      const rFeat = (await api.invoke("feature.relation.link", {
        requestId: "tf-relink-f",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      })) as RelRes;
      assert.equal(rFeat.value.unchanged, true);
      assert.equal(rFeat.value.relation.id, legacyHashEdgeId);

      const rTask = (await api.invoke("task.relation.link", {
        requestId: "tf-relink-t",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      })) as RelRes;
      assert.equal(rTask.value.unchanged, true);
      assert.equal(rTask.value.relation.id, legacyHashEdgeId);

      // Unlink from feature end succeeds and deactivates the legacy edge
      const uFeat = (await api.invoke("feature.relation.unlink", {
        requestId: "tf-unlink-f",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      })) as RelRes;
      assert.equal(uFeat.value.relation.id, legacyHashEdgeId);
      assert.equal(uFeat.value.relation.active, false);

      // Re-seed active legacy hash edge and verify unlink from task end as well
      await backend.apply(
        SCOPE,
        "reseed-legacy-task-feat",
        [
          {
            kind: "edge",
            value: {
              id: legacyHashEdgeId,
              relationType: "implements",
              fromId: taskId,
              toId: featId,
              active: true,
              evidence: null,
              version: 3,
              createdAt: "2026-12-27T10:00:00Z",
              updatedAt: "2026-12-27T10:00:00Z",
              createdBy: "owner",
              updatedBy: "owner",
            },
          },
        ],
        new AbortController().signal,
      );
      const uTask = (await api.invoke("task.relation.unlink", {
        requestId: "tf-unlink-t",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      })) as RelRes;
      assert.equal(uTask.value.relation.id, legacyHashEdgeId);
      assert.equal(uTask.value.relation.active, false);

      const snap = await backend.read(SCOPE, { limit: 100 }, new AbortController().signal);
      const items = snap.items as readonly { kind: string; value: Record<string, unknown> }[];
      const implEdges = items.filter(
        (i) => i.kind === "edge" && i.value["relationType"] === "implements" && i.value["toId"] === featId,
      );
      assert.equal(implEdges.length, 1, "must not create a duplicate implements edge");
    },
  );
});

void it("ALX-5582: implements endpoints reject mismatched pairs on use-case and feature", async () => {
  await withKernel(
    [
      { prefix: "feature", token: entityFeature, create: () => createEntityFeature({ resolveScope }) },
      { prefix: "use-case", token: entityUseCase, create: () => createEntityUseCase({ resolveScope }) },
      {
        prefix: "software-system",
        token: entitySoftwareSystem,
        create: () => createEntitySoftwareSystem({ resolveScope }),
      },
      {
        prefix: "runtime-scenario",
        token: entityRuntimeScenario,
        create: () => createEntityRuntimeScenario({ resolveScope }),
      },
    ],
    async (api) => {
      const sys = (await api.invoke("software-system.create", { requestId: "s1", name: "Core" })) as CreateRes;
      const feat = (await api.invoke("feature.create", { requestId: "f1", name: "DAG" })) as CreateRes;
      const uc = (await api.invoke("use-case.create", {
        requestId: "u1",
        ownerId: sys.value.entity.id,
        name: "Link feature",
        goal: "Connect feature to UC",
        participants: JSON.stringify([{ id: "actor", label: "User", targetRef: sys.value.entity.id }]),
      })) as CreateRes;
      const rs = (await api.invoke("runtime-scenario.create", {
        requestId: "rs1",
        ownerId: sys.value.entity.id,
        name: "Boot sequence",
      })) as CreateRes;

      await assert.rejects(() =>
        api.invoke("use-case.relation.link", {
          requestId: "bad-rs-uc",
          relationType: "implements",
          fromId: rs.value.entity.id,
          toId: uc.value.entity.id,
        }),
      );
      await assert.rejects(() =>
        api.invoke("feature.relation.link", {
          requestId: "bad-feat-rs",
          relationType: "implements",
          fromId: feat.value.entity.id,
          toId: rs.value.entity.id,
        }),
      );
      await assert.rejects(() =>
        api.invoke("feature.relation.link", {
          requestId: "bad-rs-feat",
          relationType: "implements",
          fromId: rs.value.entity.id,
          toId: feat.value.entity.id,
        }),
      );
      const feat2 = (await api.invoke("feature.create", { requestId: "f2", name: "DAG-2" })) as CreateRes;
      await assert.rejects(() =>
        api.invoke("feature.relation.link", {
          requestId: "bad-feat-feat",
          relationType: "implements",
          fromId: feat.value.entity.id,
          toId: feat2.value.entity.id,
        }),
      );
      await api.invoke("feature.relation.link", {
        requestId: "ok-feat-uc",
        relationType: "implements",
        fromId: feat.value.entity.id,
        toId: uc.value.entity.id,
      });
    },
  );
});
