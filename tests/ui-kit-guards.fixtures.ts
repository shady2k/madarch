import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiKitReuse } from "../gates/ui-kit-reuse.ts";
import { runUiLocaleFormat } from "../gates/ui-locale-format.ts";

const PAGE = "plugins/page/home/src/browser.tsx";
const UI = "plugins/ui/workspace-navigation/src/handmade.tsx";
const TABLE_GRID = "ui-arch/no-handrolled-table-grid";
const CARD_GRID = "ui-arch/no-handrolled-card-grid";
const COLLECTION = "ui-arch/page-collection-view";
const LOCALE = "i18n/implicit-locale-format";

function withRoot<T>(files: Record<string, string>, run: (root: string) => T): T {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-guards-"));
  try {
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
    }
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function uiRules(files: Record<string, string>): string[] {
  return withRoot(files, (root) => runUiKitReuse(root).map((item) => item.rule));
}

const PAGE_MOUNTS = [
  'const ids = { table: "ui.table" };',
  "context.component(ids.table);",
  "function mount(ctx: { component: (id: string) => unknown }, id: string) { ctx.component(id); }",
  'mount(context, "ui.log-viewer");',
  'const pick = () => "ui.table";',
  "context.component(pick());",
  'renderComponent({ componentId: "ui.table" });',
].join("\n");

function runCollectionFixtures(): number {
  const rules = uiRules({ [PAGE]: PAGE_MOUNTS }).filter((rule) => rule === COLLECTION);
  assert.equal(rules.length, 4);
  const imported = uiRules({
    "plugins/page/home/src/ids.ts": 'export const ID = "ui.table";',
    [PAGE]: 'import { ID } from "./ids.ts"; context.component(ID);',
  }).filter((rule) => rule === COLLECTION);
  assert.equal(imported.length, 1);
  assert.deepEqual(uiRules({ [PAGE]: 'context.component("ui.collection-view");' }), []);
  return 3;
}

function runGridFixtures(): number {
  const grid = '<div className="grid grid-cols-[minmax(7rem,11rem)_minmax(0,1fr)_4.5rem_2rem_2.75rem_1rem]" />;';
  assert.deepEqual(uiRules({ [UI]: grid }), [TABLE_GRID]);
  assert.deepEqual(uiRules({ "plugins/ui/table/src/browser.tsx": grid }), []);
  assert.deepEqual(uiRules({ [PAGE]: '<div className="grid grid-cols-[1fr_1fr_1fr]" />;' }), [TABLE_GRID]);
  const cards =
    '<div className="grid grid-cols-2">{items.map((item) => <div key={item} className="rounded border bg-panel">{item}</div>)}</div>;';
  assert.deepEqual(uiRules({ [UI]: cards }), [CARD_GRID]);
  assert.deepEqual(
    uiRules({
      "gates/ui-kit-grid-allowlist.json": JSON.stringify({ [UI]: "Approved owner layout" }),
      [UI]: grid,
    }),
    [],
  );
  return 5;
}

function runFrozenFixture(): number {
  const violations = withRoot(
    {
      "docs/doop-ui-kit-map.json": JSON.stringify({
        plugins: [{ directory: "plugin-directory", status: "blocked_doop_regression" }],
      }),
      "plugins/ui/plugin-directory/src/browser.tsx": '<div className="grid grid-cols-[1fr_1fr_1fr]" />;',
    },
    (root) => runUiKitReuse(root).filter((item) => item.rule === TABLE_GRID),
  );
  assert.equal(violations.length, 1);
  assert.equal(violations[0]?.severity, "warn");
  return 1;
}

function runLocaleFixtures(): number {
  const bad = [
    "new Date().toLocaleString();",
    "new Date().toLocaleDateString(undefined);",
    "new Date().toLocaleTimeString(null);",
  ].join("\n");
  const violations = withRoot({ [PAGE.replace("browser.tsx", "format.ts")]: bad }, runUiLocaleFormat);
  assert.equal(violations.filter((item) => item.rule === LOCALE).length, 3);
  const good = [
    'const lang = "ru-RU";',
    "new Date().toLocaleString(lang, { dateStyle: 'medium' });",
    'new Date().toLocaleDateString("ru-RU");',
    "new Date().toLocaleTimeString(locale);",
  ].join("\n");
  assert.deepEqual(withRoot({ [PAGE.replace("browser.tsx", "ok.ts")]: good }, runUiLocaleFormat), []);
  return 2;
}

export function runUiKitGuardsFixtures(): number {
  return runCollectionFixtures() + runGridFixtures() + runFrozenFixture() + runLocaleFixtures();
}
