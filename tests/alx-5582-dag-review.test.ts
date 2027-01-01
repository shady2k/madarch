import assert from "node:assert/strict";
import { it } from "node:test";
import { z } from "zod";
import {
  decodeGraphReadRow,
  graph,
  graphRow,
  type Graph,
  type GraphRow,
} from "../packages/contracts/graph/src/index.ts";
import {
  defineOperation,
  operations,
  type OperationContext,
  type OperationProvider,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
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
import { entityDetailReply, entityWriteReply } from "../test-support/entity-test-operations.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

const SCOPE = { graphId: "presentation", revision: "r1", subject: "owner" };

const writeReply = entityWriteReply.and(z.object({ outcome: z.string() }));
const relationReply = graphRow.and(
  z.object({
    outcome: z.string(),
    value: z.object({ unchanged: z.boolean(), relation: z.object({ id: z.string(), active: z.boolean() }) }),
  }),
);
const commitReply = entityDetailReply.and(z.object({ outgoing: graphRow.array() }));

const createRepository = defineOperation<GraphRow, z.infer<typeof writeReply>>("repository.create", (raw) =>
  writeReply.parse(raw),
);
const createFile = defineOperation<GraphRow, z.infer<typeof writeReply>>("file.create", (raw) => writeReply.parse(raw));
const upsertCommit = defineOperation<GraphRow, z.infer<typeof writeReply>>("commit.upsert", (raw) =>
  writeReply.parse(raw),
);
const createProduct = defineOperation<GraphRow, z.infer<typeof writeReply>>("product.create", (raw) =>
  writeReply.parse(raw),
);
const createGoal = defineOperation<GraphRow, z.infer<typeof writeReply>>("goal.create", (raw) => writeReply.parse(raw));
const createFeature = defineOperation<GraphRow, z.infer<typeof writeReply>>("feature.create", (raw) =>
  writeReply.parse(raw),
);
const createSystem = defineOperation<GraphRow, z.infer<typeof writeReply>>("software-system.create", (raw) =>
  writeReply.parse(raw),
);
const createRequirement = defineOperation<GraphRow, z.infer<typeof writeReply>>("requirement.create", (raw) =>
  writeReply.parse(raw),
);
const createUseCase = defineOperation<GraphRow, z.infer<typeof writeReply>>("use-case.create", (raw) =>
  writeReply.parse(raw),
);
const createAdr = defineOperation<GraphRow, z.infer<typeof writeReply>>("adr.create", (raw) => writeReply.parse(raw));
const createTask = defineOperation<GraphRow, z.infer<typeof writeReply>>("task.create", (raw) => writeReply.parse(raw));
const createScenario = defineOperation<GraphRow, z.infer<typeof writeReply>>("runtime-scenario.create", (raw) =>
  writeReply.parse(raw),
);
const getCommit = defineOperation<GraphRow, z.infer<typeof commitReply>>("commit.get", (raw) => commitReply.parse(raw));
const productRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("product.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("product.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};
const goalRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("goal.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("goal.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};
const featureRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("feature.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("feature.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};
const systemRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("software-system.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("software-system.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};
const requirementRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("requirement.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("requirement.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};
const useCaseRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("use-case.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("use-case.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};
const adrRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("adr.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("adr.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};
const taskRelations = {
  link: defineOperation<GraphRow, z.infer<typeof relationReply>>("task.relation.link", (raw) =>
    relationReply.parse(raw),
  ),
  unlink: defineOperation<GraphRow, z.infer<typeof relationReply>>("task.relation.unlink", (raw) =>
    relationReply.parse(raw),
  ),
};

const invalidUseCaseLink = defineOperation<GraphRow, undefined>("use-case.relation.link", () => undefined);
const invalidFeatureLink = defineOperation<GraphRow, undefined>("feature.relation.link", () => undefined);

async function withKernel(
  defs: readonly { prefix: string; token: ServiceToken<OperationProvider>; create: () => Plugin }[],
  fn: (api: Operations, backend: Graph) => Promise<void>,
) {
  const plugins = defs.map((d) => d.create());
  const providers = defs.map((d) => ({
    prefix: d.prefix,
    owner: d.prefix,
    token: d.token,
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
  api: Operations,
  leftOp: typeof productRelations,
  rightOp: typeof productRelations,
  relationType: string,
  fromId: string,
  toId: string,
  label: string,
) {
  const r1 = await leftOp.link.call(api, {
    requestId: `${label}-l1`,
    relationType,
    fromId,
    toId,
  });
  assert.equal(r1.outcome, "committed");
  assert.equal(r1.value.unchanged, false);

  const r2 = await rightOp.link.call(api, {
    requestId: `${label}-r1`,
    relationType,
    fromId,
    toId,
  });
  assert.equal(r2.outcome, "committed");
  assert.equal(r2.value.relation.id, r1.value.relation.id, `${label}: both ends must compute the same edge id`);
  assert.equal(r2.value.unchanged, true, `${label}: re-linking from inverse end must be idempotent`);

  const u1 = await rightOp.unlink.call(api, {
    requestId: `${label}-ru1`,
    relationType,
    fromId,
    toId,
  });
  assert.equal(u1.value.relation.id, r1.value.relation.id);
  assert.equal(u1.value.relation.active, false);

  const r3 = await rightOp.link.call(api, {
    requestId: `${label}-r2`,
    relationType,
    fromId,
    toId,
  });
  assert.equal(r3.value.relation.id, r1.value.relation.id);
  assert.equal(r3.value.relation.active, true);

  const u2 = await leftOp.unlink.call(api, {
    requestId: `${label}-lu1`,
    relationType,
    fromId,
    toId,
  });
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
      const repo = await createRepository.call(api, {
        requestId: "repo-1",
        name: "madarch",
      });
      const repoId = repo.value.entity.id;
      const file = await createFile.call(api, {
        requestId: "file-1",
        ownerId: repoId,
        path: "src/index.ts",
      });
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
      const upserted = await upsertCommit.call(api, {
        requestId: "commit-reimport",
        ownerId: repoId,
        hash: sha,
        commitSubject: "Updated subject",
        author_date: "2026-12-27T10:00:00Z",
      });
      assert.equal(upserted.value.entity.id, legacyCommitId, "commit id must match legacy [sha, null] id");

      const expectedRepoEdgeId = await edgeId("code.commit-repository", legacyCommitId, repoId);
      const fetched = await getCommit.call(api, { id: legacyCommitId });
      assert.equal(fetched.entity.id, legacyCommitId);
      assert.equal(fetched.entity.commitSubject, "Updated subject");
      const activeRepoEdges = fetched.outgoing.filter((e) => e.active && e.toId === repoId);
      assert.equal(activeRepoEdges.length, 1, "must have exactly one active edge between commit and repository");
      assert.equal(activeRepoEdges[0]?.id, expectedRepoEdgeId);
      assert.equal(activeRepoEdges[0].relationType, "code.commit-repository");
      const activeFileEdges = fetched.outgoing.filter((e) => e.active && e.toId === fileId);
      assert.equal(activeFileEdges.length, 1, "commit -> file edge must remain active");
      assert.equal(activeFileEdges[0]?.id, legacyFileEdgeId);

      const snap = await backend.read(SCOPE, { limit: 100 }, new AbortController().signal);
      const items = snap.items.map((item) => {
        const decoded = decodeGraphReadRow(item);
        assert.ok(decoded);
        return decoded.fact;
      });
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
      const prod = await createProduct.call(api, { requestId: "p1", name: "Madarch" });
      const goal = await createGoal.call(api, { requestId: "g1", name: "Ship v2" });
      const feat = await createFeature.call(api, { requestId: "f1", name: "DAG" });
      const sys = await createSystem.call(api, { requestId: "s1", name: "Core" });

      assert.equal(goal.value.entity.id, await entityId("goal", ["GOAL-001", null]));
      assert.equal(feat.value.entity.id, await entityId("feature", ["FEAT-001", null]));
      assert.equal(sys.value.entity.id, await entityId("software-system", ["Core", null]));

      await assertRoundTrip(
        api,
        productRelations,
        goalRelations,
        "hasGoal",
        prod.value.entity.id,
        goal.value.entity.id,
        "hasGoal",
      );
      await assertRoundTrip(
        api,
        featureRelations,
        goalRelations,
        "delivers",
        feat.value.entity.id,
        goal.value.entity.id,
        "delivers",
      );
      await assertRoundTrip(
        api,
        productRelations,
        systemRelations,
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
      const sys = await createSystem.call(api, { requestId: "s1", name: "Core" });
      const feat = await createFeature.call(api, { requestId: "f1", name: "DAG" });
      const req = await createRequirement.call(api, {
        requestId: "r1",
        statement: "Maintain DAG",
      });
      const uc = await createUseCase.call(api, {
        requestId: "u1",
        ownerId: sys.value.entity.id,
        name: "Link feature",
        goal: "Connect feature to UC",
        participants: JSON.stringify([{ id: "actor", label: "User", targetRef: sys.value.entity.id }]),
      });
      const adr = await createAdr.call(api, {
        requestId: "a1",
        title: "Use DAG",
        context: "Need DAG links",
        decision: "Keep software-system edge",
        status: "accepted",
      });

      await assertRoundTrip(
        api,
        featureRelations,
        requirementRelations,
        "implements",
        feat.value.entity.id,
        req.value.entity.id,
        "feat-req",
      );
      await assertRoundTrip(
        api,
        featureRelations,
        useCaseRelations,
        "implements",
        feat.value.entity.id,
        uc.value.entity.id,
        "feat-uc",
      );
      await assertRoundTrip(
        api,
        adrRelations,
        systemRelations,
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
      const task = await createTask.call(api, {
        requestId: "t1",
        title: "Implement DAG",
        causeId: "fixture-cause",
      });
      const feat = await createFeature.call(api, {
        requestId: "f1",
        name: "DAG",
      });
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
      const rFeat = await featureRelations.link.call(api, {
        requestId: "tf-relink-f",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      });
      assert.equal(rFeat.value.unchanged, true);
      assert.equal(rFeat.value.relation.id, legacyHashEdgeId);

      const rTask = await taskRelations.link.call(api, {
        requestId: "tf-relink-t",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      });
      assert.equal(rTask.value.unchanged, true);
      assert.equal(rTask.value.relation.id, legacyHashEdgeId);

      // Unlink from feature end succeeds and deactivates the legacy edge
      const uFeat = await featureRelations.unlink.call(api, {
        requestId: "tf-unlink-f",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      });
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
      const uTask = await taskRelations.unlink.call(api, {
        requestId: "tf-unlink-t",
        relationType: "implements",
        fromId: taskId,
        toId: featId,
      });
      assert.equal(uTask.value.relation.id, legacyHashEdgeId);
      assert.equal(uTask.value.relation.active, false);

      const snap = await backend.read(SCOPE, { limit: 100 }, new AbortController().signal);
      const items = snap.items.map((item) => {
        const decoded = decodeGraphReadRow(item);
        assert.ok(decoded);
        return decoded.fact;
      });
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
      const sys = await createSystem.call(api, { requestId: "s1", name: "Core" });
      const feat = await createFeature.call(api, { requestId: "f1", name: "DAG" });
      const uc = await createUseCase.call(api, {
        requestId: "u1",
        ownerId: sys.value.entity.id,
        name: "Link feature",
        goal: "Connect feature to UC",
        participants: JSON.stringify([{ id: "actor", label: "User", targetRef: sys.value.entity.id }]),
      });
      const rs = await createScenario.call(api, {
        requestId: "rs1",
        ownerId: sys.value.entity.id,
        name: "Boot sequence",
      });

      await assert.rejects(() =>
        invalidUseCaseLink.call(api, {
          requestId: "bad-rs-uc",
          relationType: "implements",
          fromId: rs.value.entity.id,
          toId: uc.value.entity.id,
        }),
      );
      await assert.rejects(() =>
        invalidFeatureLink.call(api, {
          requestId: "bad-feat-rs",
          relationType: "implements",
          fromId: feat.value.entity.id,
          toId: rs.value.entity.id,
        }),
      );
      await assert.rejects(() =>
        invalidFeatureLink.call(api, {
          requestId: "bad-rs-feat",
          relationType: "implements",
          fromId: rs.value.entity.id,
          toId: feat.value.entity.id,
        }),
      );
    },
  );
});
