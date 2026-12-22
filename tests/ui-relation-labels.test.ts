import "./dom.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Dictionaries } from "../packages/contracts/i18n/src/index.ts";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import {
  relationLabel as objectPageRelationLabel,
  relationSources as objectPageRelationSources,
} from "../plugins/view/object-page/src/messages.ts";
import {
  relationLabel as relationsViewLabel,
  relationSources as relationsViewSources,
} from "../plugins/view/relations/src/messages.ts";

function extractRelTypes(src: string, out: Set<string>): void {
  for (const m of src.matchAll(/relationType:\s*"([^"]+)"/g)) if (m[1]) out.add(m[1]);
  for (const m of src.matchAll(/(?:out|in):\s*\[([^\]]+)\]/gs)) {
    for (const s of (m[1] ?? "").matchAll(/"([a-zA-Z][^"]+)"/g)) if (s[1]) out.add(s[1]);
  }
}

function collectRelationTypes(dir: string, out: Set<string>): void {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) collectRelationTypes(full, out);
    else if (ent.name.endsWith(".ts")) extractRelTypes(readFileSync(full, "utf8"), out);
  }
}

function loadOwnerOperations(entityDir: string): UiComponentContext["operations"] {
  const ops: Array<UiComponentContext["operations"][number]> = [];
  for (const ent of readdirSync(entityDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const enPath = join(entityDir, ent.name, "locales", "en.json");
    const ruPath = join(entityDir, ent.name, "locales", "ru.json");
    if (!existsSync(enPath) || !existsSync(ruPath)) continue;
    const locales: Dictionaries = {
      en: JSON.parse(readFileSync(enPath, "utf8")) as Record<string, string>,
      ru: JSON.parse(readFileSync(ruPath, "utf8")) as Record<string, string>,
    };
    ops.push({
      name: `${ent.name}.list`,
      owner: ent.name,
      description: ent.name,
      collection: { space: "Entities", label: ent.name, columns: ["id"], locales },
    });
  }
  return ops;
}

async function withLocale(lang: "en" | "ru", run: () => void): Promise<void> {
  const [prevLang, prevRt, prevStored] = [
    document.documentElement.lang,
    localization(),
    localStorage.getItem("madarch.language"),
  ];
  localStorage.setItem("madarch.language", lang);
  try {
    await bootLocalization({});
    run();
  } finally {
    installLocalization(prevRt);
    document.documentElement.lang = prevLang;
    if (prevStored === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prevStored);
  }
}

void test("built-in relation types: owner, preset, and schema locales cover RU and EN in both directions", async () => {
  const entityDir = join(import.meta.dir, "..", "plugins", "entity");
  const rels = new Set<string>();
  collectRelationTypes(entityDir, rels);
  assert.ok(rels.has("deployedTo") && rels.has("code.table-database") && rels.has("partOf"));
  const ops = loadOwnerOperations(entityDir);
  const preset = PRODUCT_MANAGEMENT_PRESET.views.catalog.presentation;
  const relSources = relationsViewSources(ops);
  const objSources = objectPageRelationSources(ops);
  for (const lang of ["ru", "en"] as const) {
    await withLocale(lang, () => {
      for (const direction of ["forward", "inverse"] as const) {
        for (const rel of rels) {
          assert.notEqual(
            relationsViewLabel(rel, { direction, sources: relSources, preset }),
            rel,
            `${lang} ${direction}: view.relations missing ${rel}`,
          );
          assert.notEqual(
            objectPageRelationLabel(rel, { direction, sources: objSources, preset }),
            rel,
            `${lang} ${direction}: view.object-page missing ${rel}`,
          );
        }
      }
    });
  }
});
