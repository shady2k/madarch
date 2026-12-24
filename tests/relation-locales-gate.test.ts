import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkForeignRelationLabels, runEntityLocales } from "../gates/entity-locales.ts";
import type { Violation } from "../gates/scan.ts";

const SCHEMA_FIXTURE = `export const schema = {
  fields: { title: { type: "text" } },
  relations: { out: ["defines"], in: [] },
} as const;\n`;

function entityPluginsMap() {
  const en = { "field-title": "Title", "rel-defines:forward": "Defines", "rel-defines:inverse": "Defined by" };
  const ru = { "field-title": "Заголовок", "rel-defines:forward": "Определяет", "rel-defines:inverse": "Определено в" };
  return new Map([
    [
      "plugins/entity/demo",
      new Map<string, Readonly<Record<string, unknown>>>([
        [
          "en",
          {
            ...en,
            "rel-defines:inverse:adr:milestone": "Defined in milestone",
            "rel-foreign:forward": "Foreign",
            "rel-partOf:inverse:adr:milestone": "Part of milestone",
          },
        ],
        [
          "ru",
          {
            ...ru,
            "rel-defines:inverse:adr:milestone": "Определено в вехе",
            "rel-foreign:forward": "Чужая",
            "rel-partOf:inverse:adr:milestone": "Часть вехи",
          },
        ],
      ]),
    ],
  ]);
}

function testForeignPreset(): void {
  const out: Violation[] = [];
  const plugins = new Map([
    [
      "plugins/preset/demo",
      new Map<string, Readonly<Record<string, unknown>>>([
        ["en", { title: "Demo", "rel-documents:forward": "Documents", "rel-partOf:inverse:adr:milestone": "Part of" }],
        [
          "ru",
          { title: "Демо", "rel-documents:forward": "Документирует", "rel-partOf:inverse:adr:milestone": "Часть" },
        ],
      ]),
    ],
  ]);
  checkForeignRelationLabels(plugins, out);
  expect(out.length).toBe(4);
  expect(out[0]?.rule).toBe("i18n/foreign-relation-label");
  expect(out[0]?.file).toBe("plugins/preset/demo/locales/en.json");
  expect(out.map((v) => v.message)).toContain(
    "Relation label must live in the owning entity plugin: rel-partOf:inverse:adr:milestone",
  );
}

function testEntityOwner(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rel-locales-"));
  try {
    const schemaDir = path.join(root, "plugins/entity/demo/src");
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(path.join(schemaDir, "schema.ts"), SCHEMA_FIXTURE);
    const out = runEntityLocales(root, ["plugins/entity/demo/src/schema.ts"], entityPluginsMap());
    const foreign = out.filter((v) => v.rule === "i18n/foreign-relation-label");
    expect(foreign.map((v) => v.message)).toEqual([
      "Relation label does not belong to this entity schema: rel-foreign:forward",
      "Relation label does not belong to this entity schema: rel-partOf:inverse:adr:milestone",
      "Relation label does not belong to this entity schema: rel-foreign:forward",
      "Relation label does not belong to this entity schema: rel-partOf:inverse:adr:milestone",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("relation locale ownership gate", () => {
  test("rejects rel-* keys outside plugins/entity/*", testForeignPreset);
  test("allows rel-* keys in owning entity plugin and rejects undeclared ones", testEntityOwner);
});
