import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkSchemaPresentationFieldPurposes, runEntityLocales } from "../gates/entity-locales.ts";
import type { Violation } from "../gates/scan.ts";

const SCHEMA_FIXTURE = `export const schema = {
  fields: { title: { type: "text" }, summary: { type: "text" }, id: { type: "text" } },
  relations: { out: [], in: [] },
} as const;\n`;

function runWithLocales(en: Record<string, unknown>, ru: Record<string, unknown>): Violation[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "field-purpose-"));
  try {
    const schemaDir = path.join(root, "plugins/entity/demo/src");
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(path.join(schemaDir, "schema.ts"), SCHEMA_FIXTURE);
    const plugins = new Map([
      [
        "plugins/entity/demo",
        new Map<string, Readonly<Record<string, unknown>>>([
          ["en", en],
          ["ru", ru],
        ]),
      ],
    ]);
    return runEntityLocales(root, ["plugins/entity/demo/src/schema.ts"], plugins).filter(
      (v) => v.rule === "i18n/missing-field-purpose",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testCompletePurposes(): void {
  const out = runWithLocales(
    {
      "field-title": "Title",
      "field-title-purpose": "Short title.",
      "field-summary": "Summary",
      "field-summary-purpose": "Brief overview.",
      "field-id": "ID",
    },
    {
      "field-title": "Заголовок",
      "field-title-purpose": "Короткий заголовок.",
      "field-summary": "Резюме",
      "field-summary-purpose": "Краткое описание.",
      "field-id": "ID",
    },
  );
  expect(out).toEqual([]);
}

function testMissingAndBlankPurposes(): void {
  const out = runWithLocales(
    { "field-title": "Title", "field-title-purpose": "   ", "field-summary": "Summary", "field-id": "ID" },
    {
      "field-title": "Заголовок",
      "field-title-purpose": "Короткий заголовок.",
      "field-summary": "Резюме",
      "field-id": "ID",
    },
  );
  expect(out.map((v) => `${v.file}:${v.message}`)).toEqual([
    "plugins/entity/demo/locales/en.json:Missing field purpose: field-title-purpose",
    "plugins/entity/demo/locales/en.json:Missing field purpose: field-summary-purpose",
    "plugins/entity/demo/locales/ru.json:Missing field purpose: field-summary-purpose",
  ]);
}

function testSharedBasePurposes(): void {
  const valid: Violation[] = [];
  checkSchemaPresentationFieldPurposes(valid);
  expect(valid).toEqual([]);

  const broken: Violation[] = [];
  checkSchemaPresentationFieldPurposes(broken, {
    en: { "field-id": "Record ID" },
    ru: { "field-id": "ID записи", "field-id-purpose": "Уникальный ID." },
  });
  expect(broken.map((v) => v.message)).toEqual(["Missing shared field purpose (en): field-id-purpose"]);
}

describe("field purpose completeness gate", () => {
  test(
    "passes when all non-base fields have en/ru purposes and base field comes from schemaPresentation",
    testCompletePurposes,
  );
  test("rejects missing and blank field-*-purpose in en/ru", testMissingAndBlankPurposes);
  test("validates schemaPresentation base fields have en/ru purposes", testSharedBasePurposes);
});
