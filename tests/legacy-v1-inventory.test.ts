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
  it("accounts for all 509 legacy/v1 YAML entries, matches pinned snapshot d5ee731e7, and validates attribute fields", () => {
    const result = checkLegacyInventory(ROOT);
    expect(result.errors).toEqual([]);
    expect(result.totalEntries).toBe(509);
    expect(result.activeChecked).toBe(68);
  });

  it("rejects tampered legacyId, tampered sources, and missing/invalid attribute targetFields", () => {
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
  });
});
