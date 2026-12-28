import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkLegacyInventory, type LegacyInventoryManifest } from "../scripts/check-legacy-inventory.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const MANIFEST_PATH = path.join(ROOT, "catalog/legacy-v1-inventory.json");

function withMutatedManifest(
  mutate: (manifest: LegacyInventoryManifest) => LegacyInventoryManifest,
): ReturnType<typeof checkLegacyInventory> {
  const original = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as LegacyInventoryManifest;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-inv-test-"));
  try {
    const file = path.join(dir, "legacy-v1-inventory.json");
    fs.writeFileSync(file, JSON.stringify(mutate(original), null, 2), "utf8");
    return checkLegacyInventory(ROOT, file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("legacy/v1 catalog inventory manifest", () => {
  it("accounts for all 509 legacy/v1 YAML entries, matches pinned snapshot d5ee731e7, and validates attribute fields via AST", () => {
    const result = checkLegacyInventory(ROOT);
    expect(result.errors).toEqual([]);
    expect(result.totalEntries).toBe(509);
    expect(result.activeChecked).toBe(70);
  });

  it("rejects tampered legacyId, tampered sources, and missing/nested attribute targetFields", () => {
    const badId = withMutatedManifest((m) => ({
      ...m,
      entries: m.entries.map((e, i) => (i === 0 ? { ...e, legacyId: "tampered.id" } : e)),
    }));
    expect(badId.errors.some((e) => e.includes("legacyId mismatch"))).toBe(true);

    const badSource = withMutatedManifest((m) => ({
      ...m,
      entries: m.entries.map((e) =>
        e.legacyId === "local.product-profile" ? { ...e, sources: ["https://example.com/fake"] } : e,
      ),
    }));
    expect(badSource.errors.some((e) => e.includes("sources mismatch"))).toBe(true);

    const missingTargetField = withMutatedManifest((m) => ({
      ...m,
      entries: m.entries.map((e) =>
        e.legacyId === "local.use-case-step" ? { ...e, targetFields: ["nonexistent_field"] } : e,
      ),
    }));
    expect(missingTargetField.errors.some((e) => e.includes("does not declare field"))).toBe(true);

    const nestedObjectKey = withMutatedManifest((m) => ({
      ...m,
      entries: m.entries.map((e) => (e.legacyId === "local.use-case-step" ? { ...e, targetFields: ["type"] } : e)),
    }));
    expect(nestedObjectKey.errors.some((e) => e.includes('does not declare field "type"'))).toBe(true);
  });
});

describe("legacy/v1 catalog inventory bidirectional and snapshot pinning", () => {
  it("rejects deferred entries that already have active declarations", () => {
    const deferredActive = withMutatedManifest((m) => ({
      ...m,
      entries: m.entries.map((e) =>
        e.legacyId === "c4.deployment-node"
          ? { ...e, decision: "defer" as const, targetId: null, activeDeclaration: null }
          : e,
      ),
    }));
    expect(deferredActive.errors.some((e) => e.includes('c4.deployment-node: marked "defer"'))).toBe(true);
  });

  it("rejects tampered snapshot metadata and extra excludedPaths", () => {
    const excludedEntry = withMutatedManifest((m) => ({
      ...m,
      excludedPaths: [...m.excludedPaths, "catalog/architecture/deployment/deployment-node.yaml"],
      totalEntries: m.entries.length - 1,
      entries: m.entries.filter((e) => e.legacyId !== "c4.deployment-node"),
    }));
    expect(excludedEntry.errors.some((e) => e.includes("excludedPaths"))).toBe(true);
    expect(excludedEntry.errors.some((e) => e.includes("Snapshot entry missing from manifest"))).toBe(true);

    const tamperedRef = withMutatedManifest((m) => ({
      ...m,
      sourceRef: "0000000000000000000000000000000000000000",
    }));
    expect(tamperedRef.errors.some((e) => e.includes("sourceRef"))).toBe(true);
  });
});

function withHostUnregisteredRoot(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-inv-reg-"));
  try {
    const appSrc = path.join(dir, "apps/madarch/src");
    fs.mkdirSync(appSrc, { recursive: true });
    for (const entry of [".git", "plugins", "catalog"]) {
      fs.symlinkSync(path.join(ROOT, entry), path.join(dir, entry));
    }
    fs.symlinkSync(path.join(ROOT, "apps/madarch/src/code-entities.ts"), path.join(appSrc, "code-entities.ts"));
    const entitiesSrc = fs.readFileSync(path.join(ROOT, "apps/madarch/src/entities.ts"), "utf8");
    const withoutHost = entitiesSrc.replace(
      /\n\s*host:\s*\{\s*token:\s*entityHost,\s*create:\s*createEntityHost\s*\},/,
      "",
    );
    expect(withoutHost).not.toBe(entitiesSrc);
    fs.writeFileSync(path.join(appSrc, "entities.ts"), withoutHost, "utf8");
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("legacy/v1 catalog inventory registry binding", () => {
  it("rejects keep entries and ignores reverse lookup when targetId is removed from entities.ts", () => {
    withHostUnregisteredRoot((dir) => {
      const keepUnregistered = checkLegacyInventory(dir, MANIFEST_PATH);
      expect(
        keepUnregistered.errors.some((e) => e.includes("c4.deployment-node") && e.includes("not registered")),
      ).toBe(true);

      const original = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as LegacyInventoryManifest;
      const deferredManifest = path.join(dir, "deferred-manifest.json");
      const entries = original.entries.map((e) =>
        e.legacyId === "c4.deployment-node"
          ? { ...e, decision: "defer" as const, targetId: null, activeDeclaration: null }
          : e,
      );
      fs.writeFileSync(deferredManifest, JSON.stringify({ ...original, entries }, null, 2), "utf8");
      expect(checkLegacyInventory(dir, deferredManifest).errors).toEqual([]);
    });
  });
});
