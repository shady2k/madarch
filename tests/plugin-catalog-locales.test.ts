import assert from "node:assert/strict";
import { test } from "node:test";
import { readBuiltinCatalog } from "../plugins/platform/marketplace/src/catalog.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";

void test("every built-in plugin has display text in both catalog languages", () => {
  const catalog = readBuiltinCatalog("plugins", createMarketplaceStorage().storage);
  assert.ok(catalog.plugins.length > 0);
  for (const plugin of catalog.plugins) {
    for (const field of ["title", "description"] as const) {
      const en = plugin.locales?.en?.[field];
      const ru = plugin.locales?.ru?.[field];
      assert.ok(en?.trim(), `${plugin.id}: missing en ${field}`);
      assert.ok(ru?.trim(), `${plugin.id}: missing ru ${field}`);
      assert.match(ru, /\p{Script=Cyrillic}/u, `${plugin.id}: untranslated ${field}`);
      assert.notEqual(ru, plugin.id, `${plugin.id}: internal identifier in ${field}`);
    }
  }
});
