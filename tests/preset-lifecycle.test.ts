import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { presets } from "../apps/madarch/src/entities.ts";
import {
  graphOperationsClient,
  type GroundedWriteInput,
  type WriteInput,
} from "../packages/contracts/graph/src/operations.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildRuntimeWiring } from "../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createWorkspaceStore } from "../plugins/platform/workspace/src/store.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";

type Client = ReturnType<typeof graphOperationsClient>;
type Entry = WriteInput["writes"][number];
const text = "People need to download their receipts.";
const {
  kind,
  id: sourceId,
  ...citation
} = {
  kind: "citation",
  id: "lifecycle-source",
  source: "fixture",
  path: "README.md",
  commitSha: "a".repeat(40),
  lineStart: 1,
  lineEnd: 1,
  digest: createHash("sha256").update(text).digest("hex"),
} as const;
const grounding = { kind, id: sourceId, ...citation };

const workspaceId = "clean-product";

function testRuntime(home: string) {
  const previous = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = home;
  try {
    return buildRuntimeWiring(readHost({}, true, workspaceId), "memory", true, { domainPacks: [] });
  } finally {
    if (previous === undefined) delete process.env.MADARCH_HOME;
    else process.env.MADARCH_HOME = previous;
  }
}

function testKernel(home: string) {
  const runtime = testRuntime(home);
  const names = new Set(runtime.g.providers.map(({ token }) => token.name));
  return createKernel({
    plugins: [...runtime.g.plugins, ...runtime.start.plugins, runtime.ops, runtime.validator],
    interceptServiceCall: runtime.validator.interceptServiceCall,
    inspectExtensions: ({ name }) => (names.has(name) ? entityExtensions : undefined),
    grants: {
      [runtime.validator.manifest.id]: {},
      ...runtime.g.grants,
      ...runtime.start.grants,
      operations: { read: [...runtime.g.opReads, ...runtime.start.opReads], provide: runtime.opProvides },
    },
  });
}

async function seedSource(owner: Client) {
  const seeded = await owner.apply({
    requestId: "source-fixture",
    changes: [
      {
        kind: "support",
        value: {
          id: `node:${sourceId}`,
          validFrom: "2026-01-01T00:00:00Z",
          fact: {
            kind: "node",
            value: {
              id: sourceId,
              entityType: "file",
              title: "Source",
              content: text,
              fillMode: "deterministic",
              evidence: citation,
            },
          },
        },
      },
    ],
  });
  assert.equal(seeded.outcome, "committed", JSON.stringify(seeded));
}

function clients(ops: Operations) {
  const grant = {
    principalId: "local",
    workspaceId,
    revision: "1",
    types: ["*"],
    actions: ["read", "create", "update", "delete"],
    live: () => true,
  };
  const client = ops.forClient?.({ ...grant, via: "cli", grantId: "agent-test" });
  const web = ops.forWeb?.({ ...grant, grantId: "owner-test" });
  assert.ok(client && web);
  return { client: graphOperationsClient(client), owner: graphOperationsClient(web) };
}

async function withProduct(use: (client: Client, owner: Client) => Promise<void>) {
  const preset = presets.get("product-management");
  assert.ok(preset);
  const home = mkdtempSync(join(tmpdir(), "madarch-preset-"));
  try {
    createWorkspaceStore(createWorkspaceStorage().storage, join(home, "workspaces.json")).create({
      id: workspaceId,
      name: workspaceId,
      plugins: [preset.id, ...preset.pluginIds],
    });
    const kernel = testKernel(home);
    await kernel.start();
    try {
      await kernel.use(operations, async (ops) => {
        const { client, owner } = clients(ops);
        await seedSource(owner);
        await use(client, owner);
      });
    } finally {
      await kernel.stop();
    }
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
}

async function committed(client: Client, input: GroundedWriteInput | WriteInput) {
  const result = await client.write(input);
  assert.equal(result.outcome, "committed", JSON.stringify(result));
  return result.results ?? [];
}

async function create(client: Client, type: string, input: Extract<Entry, { action: "create" }>["input"]) {
  const [result] = await committed(client, { key: `create-${type}`, writes: [{ type, action: "create", input }] });
  assert.ok(result);
  return result.id;
}

async function grounded(client: Client, key: string, type: string, input: GroundedWriteInput["create"]["input"]) {
  const results = await committed(client, { key, create: { type, input, grounding } });
  const entity = results.find(({ ref }) => ref === "entity");
  assert.ok(entity);
  return entity.id;
}

const link = (type: string, relationType: string, fromId: string, toId: string): Entry => ({
  type,
  action: "relation.link",
  input: { relationType, fromId, toId, ...(relationType === "journey-use-case" ? { order: 1 } : {}) },
});
const status = (type: string, id: string, value: string): Entry => ({
  type,
  action: "update",
  input: { id, expectedVersion: 1, patch: { status: value } },
});

function rolledBack(result: Awaited<ReturnType<Client["write"]>>, code: string) {
  assert.equal(result.outcome, "rolled_back", JSON.stringify(result));
  assert.ok(
    result.problems?.some((problem) => problem.code === code),
    JSON.stringify(result),
  );
}

async function assertGroundedSystem(client: Client, owner: Client) {
  const catalog = await client.types({ query: "task" });
  assert.ok("types" in catalog && catalog.types.some(({ type }) => type === "task"));
  const system = await grounded(client, "system", "software-system", { name: "Receipts", description: text });
  const shown = await client.show({ id: system, include: ["fields", "edges"] });
  assert.equal(shown.status, "found");
  assert.equal(shown.fields?.description, text);
  const statement = shown.edges?.find(({ relationType }) => relationType === "has-statement");
  assert.ok(statement);
  const proof = await client.show({ id: statement.toId, include: ["edges"] });
  assert.equal(proof.status, "found");
  assert.ok(proof.edges?.some(({ relationType, toId }) => relationType === "grounded-in" && toId === sourceId));

  const revoked = await owner.apply({
    requestId: "revoke-source",
    changes: [
      {
        kind: "revoke",
        value: { id: `node:${sourceId}`, revokedAt: new Date().toISOString() },
      },
    ],
  });
  assert.equal(revoked.outcome, "committed", JSON.stringify(revoked));
  const unavailable = await client.write({
    key: "revoked-source",
    create: {
      type: "software-system",
      input: { name: "Unavailable source", description: text },
      grounding,
    },
  });
  rolledBack(unavailable, "statement_evidence_source_unavailable");
}

function useCaseFields(actor: string) {
  return {
    identifier: "UC-001",
    name: "Download a receipt",
    goal: text,
    status: "draft",
    participants: JSON.stringify([{ id: "customer", label: "Customer", targetRef: actor }]),
  };
}

async function setupLifecycle(client: Client, owner: Client) {
  const product = await create(owner, "product", { identifier: "PROD-001", name: "Receipts" });
  const system = await grounded(client, "portal", "software-system", { name: "Receipt portal", description: text });
  const actor = await create(owner, "role", { name: "Customer", requiredRelations: { partOf: [product] } });
  const useCaseInput = useCaseFields(actor);
  const missingOwner = await client.write({
    key: "no-owner",
    create: { type: "use-case", input: useCaseInput, grounding },
  });
  rolledBack(missingOwner, "required");
  const useCase = await grounded(client, "use-case", "use-case", { ...useCaseInput, ownerId: system });
  const journey = await grounded(client, "journey", "user-journey", {
    identifier: "UJ-001",
    name: "Get a receipt",
    outcome: text,
    status: "draft",
    requiredRelations: { primaryActor: [actor] },
  });
  const milestone = await grounded(client, "milestone", "milestone", {
    identifier: "MS-001",
    name: "Receipt rollout",
    criterion: text,
    status: "draft",
  });
  await committed(owner, {
    key: "links",
    writes: [
      link("use-case", "primaryActor", useCase, actor),
      link("user-journey", "partOf", journey, product),
      link("user-journey", "journey-use-case", journey, useCase),
      link("milestone", "milestone-product", milestone, product),
    ],
  });
  return { useCase, journey, milestone };
}

async function assertPublication(client: Client, owner: Client) {
  const { useCase, journey, milestone } = await setupLifecycle(client, owner);
  const rejected = await owner.write({ key: "draft-use-case", writes: [status("user-journey", journey, "active")] });
  rolledBack(rejected, "missing_relation");
  await committed(owner, { key: "publish-use-case", writes: [status("use-case", useCase, "active")] });
  await committed(owner, {
    key: "publish",
    writes: [status("user-journey", journey, "active"), status("milestone", milestone, "active")],
  });
  for (const id of [useCase, journey, milestone]) {
    const shown = await client.show({ id, include: ["fields"] });
    assert.equal(shown.status, "found");
    assert.equal(shown.fields?.status, "active");
  }
  const revocation = await owner.write({
    key: "unlink-use-case",
    writes: [
      {
        type: "user-journey",
        action: "relation.unlink",
        input: { relationType: "journey-use-case", fromId: journey, toId: useCase },
      },
    ],
  });
  rolledBack(revocation, "missing_relation");
}

void test("clean product-management discovers task and writes grounded software system", () =>
  withProduct(assertGroundedSystem));
void test("clean product-management publishes a grounded journey and milestone", () => withProduct(assertPublication));
