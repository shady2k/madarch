import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { relationLabel as objectPageRelationLabel } from "../plugins/view/object-page/src/messages.ts";
import { relationLabel as relationsViewLabel } from "../plugins/view/relations/src/messages.ts";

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

void test("built-in relation types: all registered entity relation types are localized in RU and EN", async () => {
  const rels = new Set<string>();
  collectRelationTypes(join(import.meta.dir, "..", "plugins", "entity"), rels);
  assert.ok(rels.has("deployedTo") && rels.has("code.table-database") && rels.has("partOf"));
  for (const lang of ["ru", "en"] as const) {
    await withLocale(lang, () => {
      for (const rel of rels) {
        assert.notEqual(relationsViewLabel(rel), rel, `${lang}: view.relations missing ${rel}`);
        assert.notEqual(objectPageRelationLabel(rel), rel, `${lang}: view.object-page missing ${rel}`);
      }
    });
  }
});
