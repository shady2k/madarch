import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { indexedSchemas } from "../apps/madarch/src/entities.ts";

const GROUNDING_PLUGINS = ["statement", "quote", "block"] as const;
const ROOT = path.resolve(import.meta.dir, "..");
const PRESET_ROOT = path.join(ROOT, "plugins", "preset");

interface LoadedPreset {
  readonly id: string;
  readonly plugins: readonly string[];
}

interface MissingGroundingViolation {
  readonly preset: string;
  readonly triggers: readonly string[];
  readonly missing: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPresetManifest(raw: unknown, file: string): LoadedPreset {
  if (!isRecord(raw) || !isRecord(raw["madarch"])) {
    throw new Error(`Invalid preset manifest: ${file}`);
  }
  const madarch = raw["madarch"];
  const id = madarch["id"];
  const plugins = madarch["plugins"];
  if (typeof id !== "string" || !Array.isArray(plugins) || !plugins.every((p): p is string => typeof p === "string")) {
    throw new Error(`Invalid madarch.id or madarch.plugins in ${file}`);
  }
  return { id, plugins };
}

function hasGroundingBlocks(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value["grounding"])) return false;
  const blocks = value["grounding"]["blocks"];
  if (!Array.isArray(blocks) || blocks.length === 0) return false;
  return blocks.every(
    (entry) => isRecord(entry) && typeof entry["field"] === "string" && typeof entry["kind"] === "string",
  );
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

function entitiesWithGroundingBlocks(schemas: readonly unknown[]): ReadonlySet<string> {
  const result = new Set<string>();
  for (const schema of schemas) {
    if (isRecord(schema) && typeof schema["prefix"] === "string" && hasGroundingBlocks(schema)) {
      result.add(schema["prefix"]);
    }
  }
  return result;
}

function findMissingGroundingPlugins(
  presets: readonly LoadedPreset[],
  entitiesWithBlocks: ReadonlySet<string>,
): readonly MissingGroundingViolation[] {
  const groundingSet = new Set<string>(GROUNDING_PLUGINS);
  const violations: MissingGroundingViolation[] = [];

  for (const preset of presets) {
    const pluginSet = new Set(preset.plugins);
    const triggers = preset.plugins.filter((p) => groundingSet.has(p) || entitiesWithBlocks.has(p));
    if (triggers.length === 0) continue;
    const missing = GROUNDING_PLUGINS.filter((p) => !pluginSet.has(p));
    if (missing.length > 0) {
      violations.push({ preset: preset.id, triggers, missing });
    }
  }

  return violations;
}

test("all presets with grounding entities or grounding plugins include statement, quote, and block", () => {
  const presets = loadPresets();
  expect(presets.length).toBeGreaterThanOrEqual(2);
  const entitiesWithBlocks = entitiesWithGroundingBlocks(indexedSchemas);
  expect(entitiesWithBlocks.size).toBeGreaterThan(0);

  const violations = findMissingGroundingPlugins(presets, entitiesWithBlocks);
  expect(violations).toEqual([]);
});

test("preset grounding invariant discovers grounding.blocks from registered schemas and catches missing plugins", () => {
  const entitiesWithBlocks = entitiesWithGroundingBlocks([
    { prefix: "moved-req", grounding: { blocks: [{ field: "summary", kind: "field" }] } },
    { prefix: "empty-blocks", grounding: { blocks: [] } },
    { prefix: "plain-entity" },
  ]);
  expect([...entitiesWithBlocks]).toEqual(["moved-req"]);

  const violations = findMissingGroundingPlugins(
    [
      { id: "missing-block", plugins: ["statement", "quote", "moved-req"] },
      { id: "missing-all", plugins: ["moved-req"] },
      { id: "complete", plugins: ["statement", "quote", "block", "moved-req"] },
      { id: "unrelated", plugins: ["graph", "empty-blocks", "plain-entity"] },
    ],
    entitiesWithBlocks,
  );
  expect(violations).toEqual([
    { preset: "missing-block", triggers: ["statement", "quote", "moved-req"], missing: ["block"] },
    { preset: "missing-all", triggers: ["moved-req"], missing: ["statement", "quote", "block"] },
  ]);
});
