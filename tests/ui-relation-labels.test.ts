import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Dictionaries } from "../packages/contracts/i18n/src/index.ts";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { relationSources, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { catalogRelations } from "../plugins/page/catalog/src/presentation.ts";
import { fieldLabel, relationLabel as objectPageRelationLabel } from "../plugins/page/object/src/messages.ts";
import { displayValue } from "../plugins/ui/table/src/table-config.ts";
import { edgeLabel as relationsViewLabel } from "../plugins/ui/relations/src/messages.ts";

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

function catalogFixtureLabels(
  ids: Iterable<string>,
  direction: "forward" | "inverse",
  sources: ReturnType<typeof relationSources>,
  preset: Parameters<typeof catalogRelations>[3],
  owner = "gamma",
) {
  const [from, to] = direction === "forward" ? [owner, "fixture-peer"] : ["fixture-peer", owner];
  const outgoing = [...ids].map((relation) => ({ from, to, relation }));
  return (
    catalogRelations(
      new Map([
        [from, { directedRelations: { outgoing } }],
        [to, undefined],
      ]),
      new Map([
        [from, from],
        [to, to],
      ]),
      sources,
      preset,
    ).get(owner) ?? []
  );
}

void test("built-in relation types: owner, preset, and schema locales cover RU and EN in both directions", async () => {
  const entityDir = join(import.meta.dir, "..", "plugins", "entity");
  const rels = new Set<string>();
  collectRelationTypes(entityDir, rels);
  assert.ok(rels.has("deployedTo") && rels.has("code.table-database") && rels.has("partOf"));
  const ops = loadOwnerOperations(entityDir);
  const preset = PRODUCT_MANAGEMENT_PRESET.views.catalog.presentation;
  const sources = relationSources(ops);
  for (const lang of ["ru", "en"] as const) {
    await withLocale(lang, () => {
      for (const direction of ["forward", "inverse"] as const) {
        for (const rel of rels) {
          const key = `rel-${encodeURIComponent(rel)}:${direction}`;
          const owner = ops.find((op) => op.collection?.locales?.en?.[key])?.owner;
          const [item] = catalogFixtureLabels([rel], direction, sources, preset, owner);
          const label = relationsViewLabel(rel, { direction, sources, preset, ...(owner ? { owner } : {}) });
          const expected = label === "Label unavailable" || label === "Название недоступно" ? rel : label;
          assert.equal(item?.label, expected, `${lang} ${direction}: ${rel}`);
          assert.ok(objectPageRelationLabel(rel, direction, sources));
        }
      }
    });
  }
});

void test("relation label resolution shares owner conflict handling across catalog, object-page, and relations", async () => {
  const owner = (name: string, label: string) => ({
    name: `${name}.list`,
    owner: name,
    description: name,
    collection: { space: "Entities", label: name, columns: ["id"], locales: { en: { "rel-shared:forward": label } } },
  });
  const sources = relationSources([owner("alpha", "Alpha"), owner("beta", "Beta")]);
  const preset = { namespace: "preset.test", locales: { en: { "rel-shared:forward": "Preset" } } };
  await withLocale("en", () => {
    const opts = { direction: "forward" as const, sources, preset };
    assert.equal(catalogFixtureLabels(["shared"], "forward", sources, preset)[0]?.label, "Preset");
    assert.equal(relationsViewLabel("shared", opts), "Preset");
    const descriptors = [owner("alpha", "Alpha"), owner("beta", "Beta")];
    for (const order of [descriptors, [...descriptors].reverse()]) {
      const sources = relationSources(order);
      assert.equal(objectPageRelationLabel("shared", "forward", sources, undefined, "gamma"), "Label unavailable");
      assert.equal(objectPageRelationLabel("shared", "forward", sources), "Label unavailable");
    }
  });
});

void test("ADR labels do not rename a rule's incoming partOf link on a milestone", async () => {
  const sources = relationSources(loadOwnerOperations(join(import.meta.dir, "..", "plugins", "entity")));
  const preset = PRODUCT_MANAGEMENT_PRESET.views.catalog.presentation;
  for (const [lang, generic, adr] of [
    ["en", "Contains part", "Includes ADR"],
    ["ru", "Содержит часть", "Включает решение"],
  ] as const) {
    await withLocale(lang, () => {
      const opts = { direction: "inverse" as const, owner: "milestone", sources, preset };
      assert.equal(relationsViewLabel("partOf", opts, "rule"), generic);
      assert.equal(relationsViewLabel("partOf", opts, "adr"), adr);
      assert.equal(relationsViewLabel("partOf", opts), generic);
    });
  }
});

const operations = [
  {
    owner: "demo",
    name: "demo.list",
    description: "Demo",
    collection: {
      space: "Entities",
      label: "Demo",
      columns: ["title", "status"],
      enumFields: ["status"],
      locales: { en: { "value-proposed": "Proposed", "rel-authoredBy:inverse": "Author of" } },
    },
  },
];
const context = { operations };

void test("missing UI translations render a localized placeholder and report the lookup context", async () => {
  const errors: (GraphRow | undefined)[] = [];
  const original = console.error;
  console.error = (_message, detail) => {
    errors.push(graphRow.safeParse(detail).data);
  };
  try {
    await withLocale("ru", () => {
      assert.equal(displayValue(context, "demo.list", "title", "proposed"), "proposed");
      assert.equal(displayValue(context, "demo.list", "status", "proposed"), "Название недоступно");
      assert.equal(fieldLabel("authoredBy", "demo"), "Название недоступно");
      assert.equal(
        relationsViewLabel("authoredBy", { owner: "demo", direction: "inverse", sources: relationSources(operations) }),
        "Название недоступно",
      );
    });
  } finally {
    console.error = original;
  }
  assert.deepEqual(errors, [
    { plugin: "entity.demo", key: "value-proposed", direction: "value", language: "ru" },
    { plugin: "entity.demo", key: "field-authoredBy", direction: "field", language: "ru" },
    { plugin: "entity.demo", key: "rel-authoredBy:inverse", direction: "inverse", language: "ru" },
  ]);
});
