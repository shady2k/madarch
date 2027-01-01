import { entityTestOperations } from "../test-support/entity-test-operations.ts";
import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import * as commit from "../plugins/entity/commit/src/index.ts";
import * as designFrame from "../plugins/entity/design-frame/src/index.ts";
import * as file from "../plugins/entity/file/src/index.ts";
import * as pullRequest from "../plugins/entity/pull-request/src/index.ts";
import * as repo from "../plugins/entity/repository/src/index.ts";
import * as reviewFinding from "../plugins/entity/review-finding/src/index.ts";
import * as screen from "../plugins/entity/screen/src/index.ts";
import * as softwareSystem from "../plugins/entity/software-system/src/index.ts";
import * as task from "../plugins/entity/task/src/index.ts";
import * as uiComponent from "../plugins/entity/ui-component/src/index.ts";
import * as useCase from "../plugins/entity/use-case/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

type Rec = GraphRow;
type Entry = readonly [string, typeof screen.entityScreen, typeof screen.createEntityScreen, Rec, boolean?];

const WAVE1B: readonly Entry[] = [
  ["screen", screen.entityScreen, screen.createEntityScreen, { name: "Settings", route: "/settings" }],
  [
    "design-frame",
    designFrame.entityDesignFrame,
    designFrame.createEntityDesignFrame,
    { name: "Settings desktop", canvasId: "c1", frameId: "f1", viewport: "1440×900", status: "verified" },
    true,
  ],
  [
    "ui-component",
    uiComponent.entityUiComponent,
    uiComponent.createEntityUiComponent,
    { name: "Button", category: "action", description: "Primary action button" },
  ],
  [
    "pull-request",
    pullRequest.entityPullRequest,
    pullRequest.createEntityPullRequest,
    { number: 42, title: "Add wave 1B entities", sourceBranch: "work/wave-1b", targetBranch: "main", draft: true },
    true,
  ],
  [
    "review-finding",
    reviewFinding.entityReviewFinding,
    reviewFinding.createEntityReviewFinding,
    { title: "Missing spacing", kind: "visual", severity: "minor", location: "1440×900" },
  ],
];

const OWNERS: readonly Entry[] = [
  ["repository", repo.entityRepository, repo.createEntityRepository, { name: "madarch" }],
  ["software-system", softwareSystem.entitySoftwareSystem, softwareSystem.createEntitySoftwareSystem, { name: "app" }],
  ["file", file.entityFile, file.createEntityFile, { path: "plugins/ui/button/src/index.ts" }, true],
  [
    "use-case",
    useCase.entityUseCase,
    useCase.createEntityUseCase,
    { name: "Review screen", goal: "Compare UI", participants: "[]" },
    true,
  ],
  [
    "task",
    task.entityTask,
    task.createEntityTask,
    { title: "Implement wave 1B", body: "Add 5 plugins", causeId: "fixture-cause" },
  ],
  ["commit", commit.entityCommit, commit.createEntityCommit, { hash: "deadbeef1234", commitSubject: "wave 1b" }],
];

const scope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  revision: ctx.revision,
  subject: ctx.principal.id,
});

async function bootSubset(entries: readonly Entry[]) {
  const harness = createMemoryGraph("wave1b-entities");
  const providers = entries.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const entityPlugins = entries.map(([, , fn]) => fn({ resolveScope: scope }));
  const perms = entries.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("owner:wave1b-entities", "wave1b-entities", perms);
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
  const call = entityRegressionCalls(kernel);
  return { kernel, call };
}

it("starts each wave 1B entity plugin standalone with clean RU/EN locales", async () => {
  for (const entry of WAVE1B) {
    const [prefix] = entry;
    const { kernel, call } = await bootSubset([entry]);
    try {
      const info = await call(entityTestOperations(prefix).schema, {});
      assert.equal(info.entityType, prefix);
      assert.deepEqual(Object.keys(info.locales.en).sort(), Object.keys(info.locales.ru).sort());
      assert.ok(info.locales.en["title"]);
      assert.ok(info.locales.ru["title"]);
      for (const lang of ["en", "ru"] as const) {
        for (const [k, v] of Object.entries(info.locales[lang])) {
          assert.equal(typeof v, "string", `${prefix}.${lang}.${k}`);
          assert.ok(!v.includes("(JSON)"), `${prefix}.${lang}.${k} contains (JSON)`);
        }
      }
      if (prefix === "screen") assert.equal(info.idPrefix, "SCR");
      else if (prefix === "pull-request") assert.equal(info.idPrefix, "PR");
      else assert.equal(info.idPrefix, undefined);
      assert.equal((await call(entityRegressionOps.list(`${prefix}.list`), {})).total, 0);
    } finally {
      await kernel.stop();
    }
  }
});

it("enforces required DAG owners and supports shortId + wave 1B traceability links", async () => {
  const { kernel, call } = await bootSubset([...WAVE1B, ...OWNERS]);
  try {
    let seq = 0;
    const mk = async (prefix: string, input: Rec, ownerId?: string) => {
      const res = await call(entityRegressionOps.create(`${prefix}.create`), {
        requestId: `wave1b-${++seq}`,
        ...input,
        ...(ownerId ? { ownerId } : {}),
      });
      assert.equal(res.outcome, "committed", `${prefix}.create outcome`);
      return res.value.entity;
    };

    const repoNode = await mk("repository", { name: "madarch" });
    const sysNode = await mk("software-system", { name: "app" });
    const fileNode = await mk("file", { path: "plugins/ui/button/src/index.ts" }, repoNode.id);
    const ucNode = await mk(
      "use-case",
      {
        name: "Review screen",
        goal: "Compare UI",
        participants: JSON.stringify([{ id: "u1", label: "Reviewer", targetRef: sysNode.id }]),
      },
      sysNode.id,
    );
    const taskNode = await mk("task", { title: "Implement wave 1B", body: "Add 5 plugins", causeId: "fixture-cause" });
    const commitNode = await mk("commit", { hash: "deadbeef1234", commitSubject: "wave 1b" });

    // Required DAG owners must be enforced.
    await assert.rejects(() =>
      call(entityRegressionOps.discard("design-frame.create"), { requestId: `wave1b-${++seq}`, name: "Orphan frame" }),
    );
    await assert.rejects(() =>
      call(entityRegressionOps.discard("pull-request.create"), { requestId: `wave1b-${++seq}`, title: "Orphan PR" }),
    );

    const screenNode = await mk("screen", { name: "Settings", route: "/settings" });
    // Only the two Doop breakpoints (1440×900 / 390×844) are allowed for viewport.
    await assert.rejects(() =>
      call(entityRegressionOps.discard("design-frame.create"), {
        requestId: `wave1b-${++seq}`,
        name: "Invalid viewport frame",
        ownerId: screenNode.id,
        viewport: "1440x90",
      }),
    );
    await assert.rejects(() =>
      call(entityRegressionOps.discard("design-frame.create"), {
        requestId: `wave1b-${++seq}`,
        name: "Null viewport frame",
        ownerId: screenNode.id,
        viewport: null,
      }),
    );
    const frameNode = await mk(
      "design-frame",
      { name: "Settings desktop", canvasId: "c1", frameId: "f1", viewport: "1440×900", status: "verified" },
      screenNode.id,
    );
    const mobileFrameNode = await mk(
      "design-frame",
      { name: "Settings mobile", canvasId: "c1", frameId: "f2", viewport: "390×844", status: "verified" },
      screenNode.id,
    );
    const componentNode = await mk("ui-component", { name: "Button", category: "action" });
    const prNode = await mk("pull-request", { title: "Add wave 1B", number: 42, draft: true }, repoNode.id);
    const findingNode = await mk("review-finding", { title: "Missing spacing", kind: "visual", severity: "minor" });

    assert.equal(screenNode.identifier, "SCR-001");
    assert.equal(prNode.identifier, "PR-001");
    assert.equal(frameNode.identifier, undefined);
    assert.equal(mobileFrameNode.identifier, undefined);
    assert.equal(componentNode.identifier, undefined);
    assert.equal(findingNode.identifier, undefined);

    const ln = (prefix: string, relationType: string, fromId: string, toId: string) =>
      call(entityRegressionOps.discard(`${prefix}.relation.link`), {
        requestId: `wave1b-${++seq}`,
        relationType,
        fromId,
        toId,
        evidence: "test",
      });

    await ln("screen", "supports", screenNode.id, ucNode.id);
    await ln("screen", "usesComponent", screenNode.id, componentNode.id);
    await ln("design-frame", "usesComponent", frameNode.id, componentNode.id);
    await ln("ui-component", "realises", componentNode.id, fileNode.id);
    await ln("pull-request", "implements", prNode.id, taskNode.id);
    await ln("pull-request", "contains", prNode.id, commitNode.id);
    await ln("review-finding", "targets", findingNode.id, prNode.id);
    await ln("review-finding", "targets", findingNode.id, frameNode.id);

    const prEdges = await call(entityRegressionOps.detail("pull-request.get"), { id: prNode.id });
    assert.ok(prEdges.outgoing.some((e) => e.relationType === "pr-repository" && e.toId === repoNode.id));
    assert.ok(prEdges.outgoing.some((e) => e.relationType === "implements" && e.toId === taskNode.id));
    assert.ok(prEdges.outgoing.some((e) => e.relationType === "contains" && e.toId === commitNode.id));

    const frameEdges = await call(entityRegressionOps.detail("design-frame.get"), { id: frameNode.id });
    assert.ok(frameEdges.outgoing.some((e) => e.relationType === "design.frame-screen" && e.toId === screenNode.id));
    assert.ok(frameEdges.outgoing.some((e) => e.relationType === "usesComponent" && e.toId === componentNode.id));

    const findingEdges = await call(entityRegressionOps.detail("review-finding.get"), { id: findingNode.id });
    assert.ok(findingEdges.outgoing.some((e) => e.relationType === "targets" && e.toId === prNode.id));
    assert.ok(findingEdges.outgoing.some((e) => e.relationType === "targets" && e.toId === frameNode.id));
  } finally {
    await kernel.stop();
  }
});
