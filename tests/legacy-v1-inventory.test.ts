import { describe, expect, it } from "bun:test";
import path from "node:path";
import { checkLegacyInventory } from "../scripts/check-legacy-inventory.ts";

const ROOT = path.resolve(import.meta.dir, "..");

describe("legacy/v1 catalog inventory manifest", () => {
  it("accounts for all 509 legacy/v1 YAML entries and matches active declarations with sources", () => {
    const result = checkLegacyInventory(ROOT);
    expect(result.errors).toEqual([]);
    expect(result.totalEntries).toBe(509);
    expect(result.activeChecked).toBeGreaterThan(0);
  });
});
