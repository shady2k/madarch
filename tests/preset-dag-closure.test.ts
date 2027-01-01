import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { entityReferencePolicy, indexedSchemas } from "../apps/madarch/src/entities.ts";
import type { GraphRow, Justification } from "../packages/contracts/graph/src/index.ts";
import { validateReferences } from "../plugins/data/graph/src/evidence.ts";
import { fragmentTextDigest, sha256Hex } from "../plugins/data/graph/src/grounding.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { agentGroundingScope, groundingTransaction } from "../test-support/grounding-fixtures.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const PRESET_ROOT = path.join(ROOT, "plugins", "preset");
const REQUIRED_GROUNDING_MODES = new Set(["create", "active"]);
const EPOCH = "2026-12-20T00:00:00.000Z";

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

const nodeRow = (id: string, entityType: string, extra: GraphRow = {}): Justification => ({
  id: `node:${id}`,
  validFrom: EPOCH,
  fact: { kind: "node", value: { id, entityType, ...extra } },
});

const edgeRow = (fromId: string, relationType: string, toId: string, extra: GraphRow = {}): Justification => ({
  id: `edge:${fromId}:${relationType}:${toId}`,
  validFrom: EPOCH,
  fact: {
    kind: "edge",
    value: { id: `${fromId}:${relationType}:${toId}`, fromId, relationType, toId, active: true, ...extra },
  },
});

function isNodeEntityType(row: Justification, entityType: string): boolean {
  const fact: unknown = row.fact;
  if (!isRecord(fact) || fact["kind"] !== "node" || !isRecord(fact["value"])) return false;
  return fact["value"]["entityType"] === entityType;
}

async function groundedFieldRows(ownerId: string, field: string, text: string): Promise<readonly Justification[]> {
  const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const docId = `doc-${ownerId}-${field}`;
  const doc = nodeRow(docId, "document", { fillMode: "deterministic", content: text, evidence: ev });
  const srcDigest = await sha256Hex(text);
  const fragDigest = await fragmentTextDigest(text);
  const statementId = `s:${ownerId}:${field}`;
  return [
    doc,
    nodeRow(statementId, "statement", {
      authorKind: "agent",
      acceptance: "proposed",
      freshness: "fresh",
      fragmentField: field,
      fragmentStepId: field,
      fragmentId: field,
      fragmentDigest: fragDigest,
    }),
    edgeRow(statementId, "grounded-in", docId, { evidence: { ...ev, digest: srcDigest } }),
    edgeRow(ownerId, "has-statement", statementId),
  ];
}

async function buildActivePresetFixture() {
  const criterion = "MVP pilot completed";
  const outcome = "Source connected and graph populated";
  const milestoneNode = nodeRow("ms-1", "milestone", {
    identifier: "MS-001",
    name: "MVP",
    status: "active",
    criterion,
  });
  const journeyNode = nodeRow("uj-1", "user-journey", {
    identifier: "UJ-001",
    name: "Onboard",
    status: "active",
    outcome,
  });
  const targetRows = [milestoneNode, journeyNode];
  const milestoneGround = await groundedFieldRows("ms-1", "criterion", criterion);
  const journeyGround = await groundedFieldRows("uj-1", "outcome", outcome);
  const validRows = [
    ...targetRows,
    nodeRow("prod-1", "product", { identifier: "PROD-1", name: "Madarch" }),
    nodeRow("role-1", "role", { name: "Analyst" }),
    nodeRow("uc-1", "use-case", { identifier: "UC-001", name: "Connect", status: "active" }),
    ...milestoneGround,
    ...journeyGround,
    edgeRow("ms-1", "milestone-product", "prod-1"),
    edgeRow("uj-1", "partOf", "prod-1"),
    edgeRow("uj-1", "primaryActor", "role-1"),
    edgeRow("uj-1", "journey-use-case", "uc-1"),
  ];
  return { targetRows, validRows };
}

test("clean product-management preset satisfies active grounding for milestone and user-journey", async () => {
  const presetPlugins = new Set<string>(PRODUCT_MANAGEMENT_PRESET.pluginIds);
  const presetPolicy = (node: GraphRow) => ({
    ...entityReferencePolicy(node),
    registeredTarget: (kind: string) => presetPlugins.has(kind),
  });
  const { targetRows, validRows } = await buildActivePresetFixture();
  const gaps = await validateReferences(groundingTransaction(validRows), targetRows, presetPolicy, agentGroundingScope);
  expect(gaps).toEqual([]);

  const missingProductRows = validRows.filter((row) => !isNodeEntityType(row, "product"));
  const missingProductGaps = await validateReferences(
    groundingTransaction(missingProductRows),
    targetRows,
    presetPolicy,
    agentGroundingScope,
  );
  expect(
    missingProductGaps.some(
      (gap) => gap.code === "missing_relation" && gap.entityId === "ms-1" && gap.field === "milestone-product",
    ),
  ).toBe(true);
  expect(
    missingProductGaps.some(
      (gap) => gap.code === "missing_relation" && gap.entityId === "uj-1" && gap.field === "partOf",
    ),
  ).toBe(true);
});
