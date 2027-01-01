import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  allowsEntityRelation,
  buildEntityWiring,
  entityReferencePolicy,
  indexedSchemas,
  presetPluginIds,
} from "../apps/madarch/src/entities.ts";
import { resolveHostPermissions } from "../apps/madarch/src/composition.ts";
import { graph, GRAPH_EVENTS, graphStorage, type Justification } from "../packages/contracts/graph/src/index.ts";
import {
  operationRegistry,
  operations,
  operationWriteTransaction,
  type OperationContext,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { sha256Hex } from "../plugins/data/graph/src/grounding.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const PRESET_ROOT = path.join(ROOT, "plugins", "preset");
const REQUIRED_GROUNDING_MODES = new Set(["create", "active"]);
const EPOCH = "2026-12-20T00:00:00.000Z";
const SEED_SYSTEM_ID = "software-system-pm-seed";
const WORKSPACE_ID = "pm-clean-space";

interface LoadedPreset {
  readonly id: string;
  readonly plugins: readonly string[];
}

interface DagClosureViolation {
  readonly preset: string;
  readonly entity: string;
  readonly source: "relations.required" | "keyEdge" | "grounding.requiredRelations";
  readonly relation: string;
  readonly targets: readonly string[];
}

interface EdgeContext {
  readonly preset: string;
  readonly entity: string;
  readonly pluginSet: ReadonlySet<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry): entry is string => typeof entry === "string");
}

function readPresetManifest(raw: unknown, file: string): LoadedPreset {
  if (!isRecord(raw) || !isRecord(raw["madarch"])) {
    throw new Error(`Invalid preset manifest: ${file}`);
  }
  const { id, plugins } = raw["madarch"];
  if (typeof id !== "string" || !isStringArray(plugins)) {
    throw new Error(`Invalid madarch.id or madarch.plugins in ${file}`);
  }
  return { id, plugins };
}

function loadPresets(): readonly LoadedPreset[] {
  const dirs = fs
    .readdirSync(PRESET_ROOT)
    .filter((name) => fs.statSync(path.join(PRESET_ROOT, name)).isDirectory())
    .sort();
  return dirs.map((dir) => {
    const file = path.join(PRESET_ROOT, dir, "package.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return readPresetManifest(raw, file);
  });
}

function indexSchemasByPrefix(schemas: readonly unknown[]): ReadonlyMap<string, Record<string, unknown>> {
  const byPrefix = new Map<string, Record<string, unknown>>();
  for (const schema of schemas) {
    if (isRecord(schema) && typeof schema["prefix"] === "string") {
      byPrefix.set(schema["prefix"], schema);
    }
  }
  return byPrefix;
}

function readPositiveCount(rule: Record<string, unknown>): boolean {
  const count = typeof rule["count"] === "number" ? rule["count"] : 1;
  return count > 0;
}

function readRequiredTargets(value: unknown): readonly string[] {
  if (typeof value === "string") return [value];
  return isStringArray(value) ? value : [];
}

function checkTargets(
  ctx: EdgeContext,
  source: DagClosureViolation["source"],
  relation: string,
  targets: readonly string[],
): DagClosureViolation | undefined {
  if (targets.length === 0 || targets.some((target) => ctx.pluginSet.has(target))) return undefined;
  return { preset: ctx.preset, entity: ctx.entity, source, relation, targets };
}

function keyEdgeViolations(ctx: EdgeContext, schema: Record<string, unknown>): readonly DagClosureViolation[] {
  const keyEdge = schema["keyEdge"];
  if (!isRecord(keyEdge) || keyEdge["optional"] === true || typeof keyEdge["target"] !== "string") return [];
  const relation = typeof keyEdge["relationType"] === "string" ? keyEdge["relationType"] : "keyEdge";
  const violation = checkTargets(ctx, "keyEdge", relation, [keyEdge["target"]]);
  return violation ? [violation] : [];
}

function requiredRelationViolations(ctx: EdgeContext, schema: Record<string, unknown>): readonly DagClosureViolation[] {
  const relations = schema["relations"];
  if (!isRecord(relations) || !isRecord(relations["required"])) return [];
  const out: DagClosureViolation[] = [];
  for (const [relation, rule] of Object.entries(relations["required"])) {
    if (!isRecord(rule) || !readPositiveCount(rule)) continue;
    const violation = checkTargets(ctx, "relations.required", relation, readRequiredTargets(rule["target"]));
    if (violation) out.push(violation);
  }
  return out;
}

function groundingRuleViolation(ctx: EdgeContext, rule: unknown): DagClosureViolation | undefined {
  if (!isRecord(rule) || !readPositiveCount(rule)) return undefined;
  const relation = rule["relation"];
  const targets = rule["targets"];
  const modes = rule["requiredFor"];
  if (typeof relation !== "string" || !isStringArray(targets) || !isStringArray(modes)) return undefined;
  if (!modes.some((mode) => REQUIRED_GROUNDING_MODES.has(mode))) return undefined;
  return checkTargets(ctx, "grounding.requiredRelations", relation, targets);
}

function groundingRelationViolations(
  ctx: EdgeContext,
  schema: Record<string, unknown>,
): readonly DagClosureViolation[] {
  const grounding = schema["grounding"];
  if (!isRecord(grounding) || !Array.isArray(grounding["requiredRelations"])) return [];
  return grounding["requiredRelations"].flatMap((rule) => {
    const violation = groundingRuleViolation(ctx, rule);
    return violation ? [violation] : [];
  });
}

function findDagClosureViolations(
  presets: readonly LoadedPreset[],
  schemaByPrefix: ReadonlyMap<string, Record<string, unknown>>,
): readonly DagClosureViolation[] {
  const violations: DagClosureViolation[] = [];
  for (const preset of presets) {
    const pluginSet = new Set(preset.plugins);
    for (const plugin of preset.plugins) {
      const schema = schemaByPrefix.get(plugin);
      if (!schema) continue;
      const ctx: EdgeContext = { preset: preset.id, entity: plugin, pluginSet };
      violations.push(
        ...keyEdgeViolations(ctx, schema),
        ...requiredRelationViolations(ctx, schema),
        ...groundingRelationViolations(ctx, schema),
      );
    }
  }
  return violations;
}

const SYNTHETIC_DAG_SCHEMAS = indexSchemasByPrefix([
  {
    prefix: "child-a",
    keyEdge: { relationType: "owned-by", target: "owner-a" },
    relations: { required: { "must-link": { target: ["target-x", "target-y"], count: 1 } } },
    grounding: {
      requiredRelations: [
        { relation: "active-rel", targets: ["target-active"], count: 1, requiredFor: ["active"] },
        { relation: "create-rel", targets: ["target-create"], count: 1, requiredFor: ["create"] },
        { relation: "fill-only", targets: ["target-fill"], count: 1, requiredFor: ["fill"] },
      ],
    },
  },
  {
    prefix: "child-optional",
    keyEdge: { relationType: "maybe-owned", target: "missing-owner", optional: true },
  },
]);

test("all presets are closed under required DAG relations", () => {
  const presets = loadPresets();
  expect(presets.length).toBeGreaterThanOrEqual(2);
  const schemaByPrefix = indexSchemasByPrefix(indexedSchemas);
  expect(schemaByPrefix.size).toBeGreaterThan(0);

  expect(findDagClosureViolations(presets, schemaByPrefix)).toEqual([]);
});

test("preset DAG closure invariant catches missing keyEdge, relations.required, and active/create grounding targets", () => {
  const violations = findDagClosureViolations(
    [
      { id: "broken", plugins: ["child-a", "child-optional"] },
      { id: "satisfied", plugins: ["child-a", "owner-a", "target-y", "target-active", "target-create"] },
    ],
    SYNTHETIC_DAG_SCHEMAS,
  );
  expect(violations).toEqual([
    { preset: "broken", entity: "child-a", source: "keyEdge", relation: "owned-by", targets: ["owner-a"] },
    {
      preset: "broken",
      entity: "child-a",
      source: "relations.required",
      relation: "must-link",
      targets: ["target-x", "target-y"],
    },
    {
      preset: "broken",
      entity: "child-a",
      source: "grounding.requiredRelations",
      relation: "active-rel",
      targets: ["target-active"],
    },
    {
      preset: "broken",
      entity: "child-a",
      source: "grounding.requiredRelations",
      relation: "create-rel",
      targets: ["target-create"],
    },
  ]);
});

const entityWriteSchema = z.object({
  outcome: z.string(),
  value: z.object({ entity: z.object({ id: z.string(), status: z.string().optional() }) }),
});

const entityGetSchema = z.object({
  entity: z.object({
    id: z.string(),
    status: z.string().optional(),
    version: z.number().optional(),
    fragmentField: z.string().nullish(),
    fragmentId: z.string().nullish(),
    fragmentStepId: z.string().nullish(),
  }),
});

const graphWriteReceiptSchema = z.object({
  outcome: z.string(),
  written: z.boolean().optional(),
  results: z
    .array(z.object({ ref: z.string().optional(), action: z.string(), id: z.string(), version: z.number() }))
    .optional(),
  problems: z.array(z.unknown()).optional(),
});

const outcomeSchema = z.object({ outcome: z.string() });

const scopeOf = (ctx: Pick<OperationContext, "workspaceId" | "principal" | "revision" | "audit">) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
  ...(ctx.audit ? { audit: ctx.audit } : {}),
});

const groundingEv = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };

const sourceFileItem = (id: string, text: string): Justification => ({
  id: `node:${id}`,
  validFrom: EPOCH,
  fact: {
    kind: "node",
    value: {
      id,
      entityType: "file",
      fillMode: "deterministic",
      path: "README.md",
      content: text,
      evidence: groundingEv,
    },
  },
});

function statementCreateWrite(type: string, field: string, text: string) {
  return {
    type: "statement",
    action: "create" as const,
    label: `stmt-${field}`,
    binding: { target: `entity-${field}`, field, id: field },
    input: {
      name: `Statement for ${field}`,
      page: type,
      order: 0,
      text,
      language: "en",
      author: "pm-owner",
      authorKind: "agent",
      availability: "available",
      support: "unverified",
      acceptance: "proposed",
      freshness: "fresh",
    },
  };
}

async function groundEntityWrites(
  kernel: ReturnType<typeof createProductManagementKernel>,
  api: Operations,
  spec: { type: string; id: string; field: string; text: string },
) {
  const { type, id, field, text } = spec;
  const expectedVersion = entityGetSchema.parse(await api.invoke(`${type}.get`, { id })).entity.version;
  if (typeof expectedVersion !== "number") throw new Error(`Missing version for ${type} ${id}`);
  const fragments = await kernel.use(graph, async (g) => {
    const scope = { graphId: WORKSPACE_ID, subject: "pm-owner", revision: "1" };
    return (await g.fragmentDigests?.(scope, { id, type }, [field], new AbortController().signal)) ?? [];
  });
  const [digest, entityLabel, stmtRef] = [await sha256Hex(text), `entity-${field}`, `@local:stmt-${field}:statement`];
  const entityRef = `@local:${entityLabel}:${type}`;
  return [
    statementCreateWrite(type, field, text),
    {
      type: "statement",
      action: "relation.link" as const,
      input: {
        relationType: "grounded-in",
        fromId: stmtRef,
        toId: `file-${field}`,
        evidence: { ...groundingEv, digest },
      },
    },
    {
      type,
      action: "update" as const,
      label: entityLabel,
      ...(fragments.length ? { fragments } : {}),
      input: { id, expectedVersion, patch: { [field]: text, evidence: stmtRef } },
    },
    {
      type,
      action: "relation.link" as const,
      input: { relationType: "has-statement", fromId: entityRef, toId: stmtRef, evidence: stmtRef },
    },
  ];
}

function pmSeedItems(seedDocs: readonly Justification[]): readonly Justification[] {
  const sysValue = { id: SEED_SYSTEM_ID, entityType: "software-system", name: "Source manager" };
  return [{ id: `node:${SEED_SYSTEM_ID}`, validFrom: EPOCH, fact: { kind: "node", value: sysValue } }, ...seedDocs];
}

function pmHost(permissions: readonly string[]) {
  return {
    current: () => ({
      principal: { id: "pm-owner" },
      workspaceId: WORKSPACE_ID,
      revision: "1",
      permissions,
      via: "system" as const,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
}

function createProductManagementKernel(seedDocs: readonly Justification[]) {
  const wiring = buildEntityWiring(scopeOf, "product-management", undefined, () => EPOCH);
  const permissions = [
    ...new Set([
      ...resolveHostPermissions(new Set(presetPluginIds("product-management"))),
      "workspace.owner",
      "graph.read",
      "graph.write",
    ]),
  ];
  const graphOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, atomicWrites: true });
  return createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage({ graphId: WORKSPACE_ID, items: pmSeedItems(seedDocs) }),
      createGraph(allowsEntityRelation, entityReferencePolicy),
      graphOps,
      ...wiring.plugins,
      createOperations({
        host: pmHost(permissions),
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }, ...wiring.providers],
        validator: createContractValidator(),
        allowRegistration: true,
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations, operationWriteTransaction] },
      ...wiring.grants,
      operations: { read: [graphOperations, ...wiring.opReads], provide: [operations, operationRegistry] },
    },
  });
}

async function createEntityId(api: Operations, op: string, input: Record<string, unknown>): Promise<string> {
  const raw = await api.invoke(op, input);
  const res = entityWriteSchema.safeParse(raw);
  if (!res.success || res.data.outcome !== "committed") {
    throw new Error(`${op} failed: ${JSON.stringify(raw)}`);
  }
  return res.data.value.entity.id;
}

async function linkRequired(api: Operations, op: string, input: Record<string, unknown>): Promise<void> {
  const res = outcomeSchema.parse(await api.invoke(op, input));
  expect(res.outcome).toBe("committed");
}

async function publishAndReadStatus(
  api: Operations,
  prefix: string,
  id: string,
  requestId: string,
): Promise<string | undefined> {
  const raw = await api.invoke(`${prefix}.update`, { requestId, id, patch: { status: "active" } });
  const updated = entityWriteSchema.safeParse(raw);
  if (!updated.success || updated.data.outcome !== "committed") {
    throw new Error(`${prefix}.update failed: ${JSON.stringify(raw)}`);
  }
  const loaded = entityGetSchema.parse(await api.invoke(`${prefix}.get`, { id }));
  return loaded.entity.status;
}

async function linkDraftRelations(
  api: Operations,
  ids: { productId: string; roleId: string; useCaseId: string; milestoneId: string; journeyId: string },
) {
  await linkRequired(api, "use-case.relation.link", {
    requestId: "uc-actor",
    relationType: "primaryActor",
    fromId: ids.useCaseId,
    toId: ids.roleId,
  });
  await linkRequired(api, "milestone.relation.link", {
    requestId: "ms-prod",
    relationType: "milestone-product",
    fromId: ids.milestoneId,
    toId: ids.productId,
  });
  await linkRequired(api, "user-journey.relation.link", {
    requestId: "uj-prod",
    relationType: "partOf",
    fromId: ids.journeyId,
    toId: ids.productId,
  });
  await linkRequired(api, "user-journey.relation.link", {
    requestId: "uj-uc",
    relationType: "journey-use-case",
    fromId: ids.journeyId,
    toId: ids.useCaseId,
    order: 10,
  });
}

async function seedDraftEntities(api: Operations, goal: string, criterion: string, outcome: string) {
  const productId = await createEntityId(api, "product.create", {
    requestId: "prod-1",
    identifier: "PROD-1",
    name: "Madarch",
  });
  const roleId = await createEntityId(api, "role.create", {
    requestId: "role-1",
    name: "Analyst",
    requiredRelations: { partOf: [productId] },
  });
  const participants = JSON.stringify([{ id: "analyst", label: "Analyst", targetRef: roleId }]);
  const useCaseId = await createEntityId(api, "use-case.create", {
    requestId: "uc-1",
    ownerId: SEED_SYSTEM_ID,
    identifier: "UC-001",
    name: "Connect a source",
    goal,
    participants,
    status: "draft",
  });
  const milestoneId = await createEntityId(api, "milestone.create", {
    requestId: "ms-1",
    identifier: "MS-001",
    name: "MVP",
    criterion,
    status: "draft",
  });
  const journeyId = await createEntityId(api, "user-journey.create", {
    requestId: "uj-1",
    identifier: "UJ-001",
    name: "Onboard a source",
    outcome,
    status: "draft",
    requiredRelations: { primaryActor: [roleId] },
  });
  await linkDraftRelations(api, { productId, roleId, useCaseId, milestoneId, journeyId });
  return { useCaseId, milestoneId, journeyId };
}

const REQUIRED_OPS = [
  "graph.write",
  "product.create",
  "milestone.create",
  "milestone.update",
  "milestone.get",
  "user-journey.create",
  "user-journey.update",
  "user-journey.get",
] as const;

async function applyGroundingBatch(
  kernel: ReturnType<typeof createProductManagementKernel>,
  api: Operations,
  ids: { useCaseId: string; milestoneId: string; journeyId: string },
  texts: { goal: string; criterion: string; outcome: string },
) {
  const targets = [
    { type: "use-case", id: ids.useCaseId, field: "goal", text: texts.goal },
    { type: "milestone", id: ids.milestoneId, field: "criterion", text: texts.criterion },
    { type: "user-journey", id: ids.journeyId, field: "outcome", text: texts.outcome },
  ];
  const writes = (await Promise.all(targets.map((spec) => groundEntityWrites(kernel, api, spec)))).flat();
  const cli = api.forClient?.({
    principalId: "pm-owner",
    grantId: "pm-seed-cli",
    workspaceId: WORKSPACE_ID,
    revision: "1",
    types: ["code.file", "doc.statement", "doc.use-case", "milestone", "doc.user-journey"],
    actions: ["create", "update", "read"],
    via: "cli",
    live: () => true,
  });
  if (!cli) throw new Error("operations.forClient is unavailable");
  const raw = await cli.invoke("graph.write", { key: "apply-grounding", writes });
  const receipt = graphWriteReceiptSchema.parse(raw);
  if (receipt.outcome !== "committed") {
    throw new Error(`graph.write rolled back: ${JSON.stringify(raw)}`);
  }
  expect(receipt.outcome).toBe("committed");
  for (const spec of targets) {
    const stmtId = receipt.results?.find((entry) => entry.ref === `stmt-${spec.field}`)?.id;
    expect(stmtId).toBeDefined();
    const stmt = entityGetSchema.parse(await api.invoke("statement.get", { id: stmtId }));
    expect(stmt.entity.fragmentField).toBe(spec.field);
    expect(stmt.entity.fragmentId).toBe(spec.field);
    expect(stmt.entity.fragmentStepId).toBe(spec.field);
  }
}

test("clean product-management workspace publishes milestone and user-journey to status=active via standard operations", async () => {
  const texts = {
    goal: "Connect a source to the graph",
    criterion: "MVP pilot completed",
    outcome: "Source connected and graph populated",
  };
  const kernel = createProductManagementKernel([
    sourceFileItem("file-goal", texts.goal),
    sourceFileItem("file-criterion", texts.criterion),
    sourceFileItem("file-outcome", texts.outcome),
  ]);
  await kernel.start();
  try {
    await kernel.use(operations, async (api) => {
      const listed = new Set(api.list());
      for (const name of REQUIRED_OPS) expect(listed.has(name)).toBe(true);
      const ids = await seedDraftEntities(api, texts.goal, texts.criterion, texts.outcome);
      const ungrounded = outcomeSchema.parse(
        await api.invoke("milestone.update", {
          requestId: "ms-ungrounded",
          id: ids.milestoneId,
          patch: { status: "active" },
        }),
      );
      expect(ungrounded.outcome).toBe("rolled_back");
      await applyGroundingBatch(kernel, api, ids, texts);
      expect(await publishAndReadStatus(api, "use-case", ids.useCaseId, "publish-uc")).toBe("active");
      expect(await publishAndReadStatus(api, "milestone", ids.milestoneId, "publish-ms")).toBe("active");
      expect(await publishAndReadStatus(api, "user-journey", ids.journeyId, "publish-uj")).toBe("active");
    });
  } finally {
    await kernel.stop();
  }
});
