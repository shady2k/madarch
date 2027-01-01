import { z } from "zod";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import {
  defineEntityTestOperation,
  entityDetailReply,
  entityTestOperations,
  type EntityCall,
} from "../test-support/entity-test-operations.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { expect, test } from "bun:test";
import {
  operations,
  PublicOperationError,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityBlock, entityBlock } from "../plugins/entity/block/src/index.ts";
import { parseInlineRefs } from "../plugins/entity/block/src/list-by-owner.ts";
import { unwrapDetailEntity } from "../plugins/entity/block/src/list-owner-access.ts";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { createEntityOrganization, entityOrganization } from "../plugins/entity/organization/src/index.ts";
import { createEntityRole, entityRole } from "../plugins/entity/role/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (c: OperationContext) => ({
  audit: {
    actor: { kind: "user", id: c.principal.id, name: "Fixture user" },
    via: "web",
    effectivePrincipal: { id: c.principal.id, revision: c.revision, scope: { permissions: [] } },
  } as const,
  graphId: c.workspaceId,
  revision: c.revision,
  subject: c.principal.id,
});
const ALL_PERMS = [
  "milestone.read",
  "milestone.write",
  "block.read",
  "block.write",
  "statement.read",
  "statement.write",
  "glossary-term.read",
  "glossary-term.write",
  "organization.read",
  "organization.write",
  "role.read",
  "role.write",
];

function withFixtureOperations(
  plugin: ReturnType<typeof createEntityRole>,
  transform: (op: OperationSpec) => OperationSpec,
) {
  return {
    ...plugin,
    setup: (ctx: Parameters<typeof plugin.setup>[0]) =>
      plugin.setup({
        ...ctx,
        provide(token, value, forConsumer) {
          const provider = value as OperationProvider;
          const operations = provider.operations.map(transform);
          return ctx.provide(token, { ...provider, operations } as typeof value, forConsumer);
        },
      }),
  };
}

const roleReadOperation = defineEntityTestOperation("role.get", entityDetailReply);
const milestone = entityTestOperations("milestone");
const milestoneSchema = defineEntityTestOperation(
  "milestone.schema",
  graphRow.and(
    z.object({
      presentation: z.object({ acceptsBlocks: z.boolean() }).optional(),
    }),
  ),
);
const milestoneGet = defineEntityTestOperation("milestone.get", entityDetailReply);
const milestoneConfirm = defineEntityTestOperation("milestone.confirm", graphRow);
const milestoneUpdate = defineEntityTestOperation("milestone.update", graphRow);
const blockCreate = entityTestOperations("block").create;
const statementCreate = entityTestOperations("statement").create;
const termCreate = entityTestOperations("glossary-term").create;
const orgCreate = entityTestOperations("organization").create;
const roleCreate = entityTestOperations("role").create;
const linkOutcome = graphRow.and(z.object({ outcome: z.string() }));
const statementLink = defineEntityTestOperation("statement.relation.link", linkOutcome);
const blockLink = defineEntityTestOperation(
  "block.relation.link",
  linkOutcome.and(
    z.object({
      value: z.object({ entity: z.object({ note: z.string().optional() }) }).optional(),
    }),
  ),
);
const blockList = defineEntityTestOperation(
  "block.list-by-owner",
  graphRow.and(
    z.object({
      items: graphRow.array(),
      blocks: graphRow.and(z.object({ id: z.string() })).array(),
      statements: graphRow
        .and(
          z.object({
            references: graphRow.and(z.object({ label: z.string() })).array(),
          }),
        )
        .array(),
    }),
  ),
);

function createRoleFixture(options: Parameters<typeof createEntityRole>[0], denyRead: boolean) {
  const plugin = createEntityRole(options);
  if (!denyRead) return plugin;
  return withFixtureOperations(plugin, (op) =>
    op.name === roleReadOperation.name
      ? {
          ...op,
          handler: () => {
            throw new PublicOperationError("access_denied");
          },
        }
      : op,
  );
}

function createMilestoneFixture(options: Parameters<typeof createEntityMilestone>[0]) {
  return withFixtureOperations(createEntityMilestone(options), (op) =>
    op.entitySchema ? { ...op, name: "milestone.describe-type" } : op,
  );
}

async function startFixture(perms: readonly string[] = ALL_PERMS, denyRoleRead = false, renameSchema = false) {
  const defs = [
    ["milestone", entityMilestone, renameSchema ? createMilestoneFixture : createEntityMilestone],
    ["block", entityBlock, createEntityBlock],
    ["statement", entityStatement, createEntityStatement],
    ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm],
    ["organization", entityOrganization, createEntityOrganization],
    ["role", entityRole, (options: Parameters<typeof createEntityRole>[0]) => createRoleFixture(options, denyRoleRead)],
  ] as const;
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const host = createTestHost("owner", "ws-1", [...perms]);
  const revoke = (perm: string) => {
    host.set(
      "owner",
      "ws-1",
      host.current().permissions.filter((p) => p !== perm),
    );
  };
  const plugins = [
    createMemoryGraphStorage(),
    createGraph(),
    ...defs.map(([, , create]) => create({ resolveScope })),
    createOperations({ host, providers, validator: createContractValidator() }),
  ];
  const kernel = createKernel({
    plugins,
    grants: Object.fromEntries(plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }])),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  const call: EntityCall = (operation, input) => kernel.use(operations, (api) => operation.call(api, input));
  const desc = (name: string) => kernel.use(operations, (api) => api.describe(name));
  return { kernel, call, desc, revoke };
}

async function seedOrderedBlocks(call: EntityCall, suffix = "") {
  const ms = await call(milestone.create, {
    requestId: `req-ms${suffix}`,
    identifier: `M1${suffix}`,
    name: "Milestone 1",
  });
  const b1 = await call(blockCreate, {
    requestId: `req-b1${suffix}`,
    name: `b1${suffix}`,
    title: "Alpha",
  });
  const b2 = await call(blockCreate, {
    requestId: `req-b2${suffix}`,
    name: `b2${suffix}`,
    title: "Beta",
  });
  const link1 = await call(blockLink, {
    requestId: `req-l1${suffix}`,
    relationType: "has-block",
    fromId: ms.value.entity.id,
    toId: b1.value.entity.id,
    placement: { at: "last" },
    note: "Fixture link note",
  });
  const link2 = await call(blockLink, {
    requestId: `req-l2${suffix}`,
    relationType: "has-block",
    fromId: ms.value.entity.id,
    toId: b2.value.entity.id,
    placement: { at: "first" },
  });
  return { msId: ms.value.entity.id, outcomes: [link1.outcome, link2.outcome], note: link1.value?.entity.note };
}

test("block dynamic ownership publishes acceptsBlocks, links ordered blocks without BLOCK_OWNERS, and lists in order", async () => {
  const { kernel, call, desc } = await startFixture();
  try {
    const msSchema = await call(milestoneSchema, {});
    const pres = msSchema.presentation;
    expect(pres?.acceptsBlocks).toBe(true);
    expect((await desc(blockList.name))?.objectRole).toBe("blocks");

    const { msId, outcomes, note } = await seedOrderedBlocks(call);
    expect(note).toBe("Fixture link note");
    expect(outcomes).toEqual(["committed", "committed"]);

    const listed = await call(blockList, { owner: { entityKind: "milestone", id: msId } });
    expect(listed.blocks.map((b) => b.title)).toEqual(["Beta", "Alpha"]);
    expect(listed.items.map((i) => i.value)).toEqual(["Beta", "Alpha"]);
  } finally {
    await kernel.stop();
  }
});

test("block placement and listing accept a registered owner schema without a .schema suffix", async () => {
  const { kernel, call } = await startFixture(ALL_PERMS, false, true);
  try {
    const { msId, outcomes, note } = await seedOrderedBlocks(call);
    expect(outcomes).toEqual(["committed", "committed"]);
    expect(note).toBe("Fixture link note");
    const listed = await call(blockList, {
      owner: { entityKind: "milestone", id: msId },
    });
    expect(listed.blocks.map((block) => block.title)).toEqual(["Beta", "Alpha"]);
  } finally {
    await kernel.stop();
  }
});

async function expectRejects(p: Promise<object>, pattern?: RegExp): Promise<void> {
  try {
    await p;
  } catch (err) {
    if (pattern) expect(err instanceof Error ? err.message : String(err)).toMatch(pattern);
    return;
  }
  throw new Error("Expected promise to reject");
}

test("block.list-by-owner rejects when owner read access is denied", async () => {
  const { kernel, call } = await startFixture(["block.read"]);
  try {
    await expectRejects(call(blockList, { owner: { entityKind: "milestone", id: "ms-1" } }));
  } finally {
    await kernel.stop();
  }
});

test("block.list-by-owner distinguishes missing owner from empty owner", async () => {
  const { kernel, call } = await startFixture();
  try {
    await expectRejects(call(blockList, { owner: { entityKind: "milestone", id: "missing-id" } }));
    const emptyMs = await call(milestone.create, {
      requestId: "req-empty-ms",
      identifier: "M-EMPTY",
      name: "Empty Milestone",
    });
    const res = await call(blockList, {
      owner: { entityKind: "milestone", id: emptyMs.value.entity.id },
    });
    expect(res).toEqual({ items: [], blocks: [], statements: [] });
    await expectRejects(
      call(blockList, {
        owner: { entityKind: "milestone", id: emptyMs.value.entity.id, unexpected: true },
      }),
      /Invalid input/,
    );
  } finally {
    await kernel.stop();
  }
});

const stmtPayload = (requestId: string, name: string, text: string) => ({
  requestId,
  page: "p1",
  name,
  section: null,
  order: 1,
  text,
  fragmentField: "steps",
  fragmentStepId: "step-1",
  language: "en",
  author: "owner",
  authorKind: "person",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
  staleReason: null,
});

async function linkFirstBlockStatement(call: EntityCall, reqPrefix: string, text: string) {
  const seeded = await seedOrderedBlocks(call, reqPrefix);
  const listed = await call(blockList, {
    owner: { entityKind: "milestone", id: seeded.msId },
  });
  const firstBlock = listed.blocks[0];
  if (!firstBlock) throw new Error("Expected seeded block");
  const st = await call(statementCreate, stmtPayload(`${reqPrefix}-st`, `${reqPrefix}-name`, text));
  const linkRes = await call(blockLink, {
    requestId: `${reqPrefix}-bs`,
    relationType: "has-statement",
    fromId: firstBlock.id,
    toId: st.value.entity.id,
    placement: { at: "last" },
  });
  expect(linkRes.outcome).toBe("committed");
  return { ownerId: seeded.msId, statementId: st.value.entity.id };
}

test("block.list-by-owner reads target statements amid unrelated noise", async () => {
  const { kernel, call } = await startFixture();
  try {
    const { ownerId: msId } = await linkFirstBlockStatement(call, "noise", "Secret statement text");
    await call(statementCreate, stmtPayload("req-st-noise", "noise-stmt", "Unrelated statement"));
    await call(blockCreate, { requestId: "req-b-noise", name: "noise", title: "Unrelated block" });
    const full = await call(blockList, {
      owner: { entityKind: "milestone", id: msId },
    });
    expect(full.items.map((i) => i.value)).toEqual(["Secret statement text", "Alpha"]);
    expect(full.statements).toMatchObject([
      { statement: { text: "Secret statement text", fragmentField: "steps", fragmentStepId: "step-1" }, grounds: [] },
    ]);
  } finally {
    await kernel.stop();
  }
});

test("block.list-by-owner rejects when statement.read is denied", async () => {
  const { kernel, call, revoke } = await startFixture();
  try {
    const { ownerId: msId } = await linkFirstBlockStatement(call, "deny", "Protected statement");
    const before = await call(blockList, {
      owner: { entityKind: "milestone", id: msId },
    });
    expect(before.items.map((i) => i.value)).toEqual(["Protected statement", "Alpha"]);
    revoke("statement.read");
    await expectRejects(call(blockList, { owner: { entityKind: "milestone", id: msId } }));
  } finally {
    await kernel.stop();
  }
});

async function seedFragmentReferences(call: EntityCall, first: string, second: string) {
  const term = await call(termCreate, {
    requestId: "term",
    identifier: "GT-1",
    name: "Checkpoint",
    definition: "A saved version",
    status: "active",
  });
  const org = await call(orgCreate, { requestId: "org", name: "Fixture organization" });
  const role = await call(roleCreate, {
    requestId: "role",
    name: "Reviewer",
    status: "active",
    requiredRelations: { partOf: [org.value.entity.id] },
  });
  const link = (fromId: string, toId: string, requestId: string) =>
    call(statementLink, { fromId, toId, requestId, relationType: "about" });
  expect((await link(first, term.value.entity.id, "about-term")).outcome).toBe("committed");
  expect((await link(second, role.value.entity.id, "about-role")).outcome).toBe("committed");
}

test("block detail projection validates dynamic graph rows", () => {
  const detail = { operation: "fixture.read", inputField: "key", idField: "key" };
  const row = { key: "node", optional: undefined, extra: { flags: [true, null], name: "Nested" } };
  expect(unwrapDetailEntity(row, detail)).toEqual(row);
  const wrapped = { ...detail, entityField: "payload" };
  expect(unwrapDetailEntity({ payload: row, ignored: () => null }, wrapped)).toEqual(row);
  expect(unwrapDetailEntity({ payload: { key: "node", extra: { invalid: () => null } } }, wrapped)).toBeUndefined();
});

test("inline fragment references retain valid siblings and reject malformed entries", () => {
  expect(
    parseInlineRefs(
      JSON.stringify([
        { targetId: " b ", surface: " Beta ", occurrence: 0, extra: true },
        null,
        [],
        { targetId: " ", surface: "Ignored" },
        { targetId: "b", surface: "Ignored", occurrence: -1 },
        { targetId: "b", surface: "Ignored", occurrence: Number.MAX_SAFE_INTEGER + 1 },
        { targetId: "b", surface: "Ignored", occurrence: null },
        { targetId: "b", surface: "Ignored", occurrence: "1" },
        { targetId: "a", surface: "Alpha", occurrence: Number.MAX_SAFE_INTEGER },
        { targetId: "a", surface: "Another mention" },
      ]),
    ),
  ).toEqual([
    { targetId: "b", surface: "Beta", occurrence: 0 },
    { targetId: "a", surface: "Alpha", occurrence: Number.MAX_SAFE_INTEGER },
    { targetId: "a", surface: "Another mention" },
  ]);
  expect(parseInlineRefs("{")).toEqual([]);
  expect(parseInlineRefs('"not an array"')).toEqual([]);
});

test("fragment references are scoped to the owner and filtered on every read", async () => {
  const { kernel, call, revoke } = await startFixture();
  try {
    const first = await linkFirstBlockStatement(call, "first", "First statement");
    const second = await linkFirstBlockStatement(call, "second", "Second statement");
    await seedFragmentReferences(call, first.statementId, second.statementId);
    const list = (id: string) =>
      call(blockList, {
        owner: { entityKind: "milestone", id },
      });
    expect((await list(first.ownerId)).statements).toMatchObject([
      {
        statement: { fragmentField: "steps", fragmentStepId: "step-1" },
        references: [{ label: "Checkpoint", description: "A saved version", role: false }],
      },
    ]);
    expect((await list(second.ownerId)).statements).toMatchObject([
      {
        statement: { fragmentField: "steps", fragmentStepId: "step-1" },
        references: [{ label: "Reviewer", role: true }],
      },
    ]);
    revoke("glossary-term.read");
    expect((await list(first.ownerId)).statements).toMatchObject([{ references: [] }]);
    expect((await list(second.ownerId)).statements).toMatchObject([{ references: [{ label: "Reviewer" }] }]);
    revoke("role.read");
    expect((await list(second.ownerId)).statements).toMatchObject([{ references: [] }]);
  } finally {
    await kernel.stop();
  }
});

test("a row-level denial hides only the denied fragment reference", async () => {
  const { kernel, call } = await startFixture(ALL_PERMS, true);
  try {
    const { ownerId, statementId } = await linkFirstBlockStatement(call, "denied-role", "First statement");
    await seedFragmentReferences(call, statementId, statementId);
    const result = await call(blockList, {
      owner: { entityKind: "milestone", id: ownerId },
    });
    expect(result.statements[0]?.references.map(({ label }) => label)).toEqual(["Checkpoint"]);
  } finally {
    await kernel.stop();
  }
});

test("public confirmation stays on the reviewed version and requires write access", async () => {
  const { kernel, call, revoke } = await startFixture();
  try {
    const { msId: id } = await seedOrderedBlocks(call);
    const confirm = (requestId: string) => call(milestoneConfirm, { id, requestId, expectedVersion: 1 });
    expect(await confirm("confirm")).toMatchObject({ outcome: "committed" });
    const read = () => call(milestoneGet, { id });
    const confirmed = await read();
    expect(confirmed.entity).toMatchObject({ version: 1, confirmation: { version: 1, by: "owner" } });
    expect(Date.parse((confirmed.entity.confirmation as { at: string }).at)).toBeGreaterThan(0);
    const updated = await call(milestoneUpdate, {
      id,
      requestId: "edit",
      expectedVersion: 1,
      patch: { name: "Edited milestone" },
    });
    expect(updated).toMatchObject({ outcome: "committed" });
    expect(await confirm("stale")).toMatchObject({ outcome: "rolled_back", conflict: "version" });
    expect((await read()).entity.confirmation).toBeUndefined();
    revoke("milestone.write");
    await expectRejects(call(milestoneConfirm, { id, requestId: "denied", expectedVersion: 2 }));
  } finally {
    await kernel.stop();
  }
});
