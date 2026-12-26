import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiKitReuse } from "../gates/ui-kit-reuse.ts";
import { runUiLocaleFormat } from "../gates/ui-locale-format.ts";
import { runUiKitGuardsFixtures } from "./ui-kit-guards.fixtures.ts";

function withFiles<T>(files: Record<string, string>, run: (root: string) => T): T {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-guards-test-"));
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

const rules = (files: Record<string, string>): string[] =>
  withFiles(files, (root) => runUiKitReuse(root).map((item) => item.rule));

test("rejects indirect table and log-viewer mounts in pages", () => {
  const found = rules({
    "plugins/page/home/src/browser.tsx": `
      const ids = { table: "ui.table" };
      context.component(ids.table);
      function mount(ctx: any, id: string) { ctx.component(id); }
      mount(context, "ui.log-viewer");
      const pick = () => "ui.table";
      context.component(pick());
      renderComponent({ componentId: "ui.table" });
    `,
  });
  expect(found.filter((rule) => rule === "ui-arch/page-collection-view").length).toBe(4);
});

test("allows collection-view and resolves imported component constants", () => {
  expect(
    rules({
      "plugins/page/home/src/ids.ts": 'export const ID = "ui.table";',
      "plugins/page/home/src/browser.tsx": 'import { ID } from "./ids.ts"; context.component(ID);',
    }),
  ).toContain("ui-arch/page-collection-view");
  expect(rules({ "plugins/page/home/src/browser.tsx": 'context.component("ui.collection-view");' })).toEqual([]);
});

test("rejects hand-rolled table and card grids in composite UI plugins and pages", () => {
  const ui = "plugins/ui/workspace-navigation/src/handmade.tsx";
  expect(
    rules({
      [ui]: '<div className="grid grid-cols-[minmax(7rem,11rem)_minmax(0,1fr)_4.5rem_2rem_2.75rem_1rem]" />;',
      "plugins/ui/table/src/browser.tsx": '<div className="grid grid-cols-[1fr_1fr_1fr]" />;',
      "plugins/page/home/src/browser.tsx": '<div className="grid grid-cols-[1fr_1fr_1fr]" />;',
      "plugins/ui/workspace-navigation/src/cards.tsx":
        '<div className="grid grid-cols-2">{items.map((item) => <div key={item} className="rounded border bg-panel">{item}</div>)}</div>;',
    }),
  ).toEqual([
    "ui-arch/no-handrolled-table-grid",
    "ui-arch/no-handrolled-card-grid",
    "ui-arch/no-handrolled-table-grid",
  ]);
});

test("rejects implicit locale formatting and accepts explicit locales", () => {
  const file = "plugins/page/home/src/format.ts";
  const violations = withFiles(
    {
      [file]:
        "new Date().toLocaleString();\nnew Date().toLocaleDateString(undefined);\nnew Date().toLocaleTimeString(null);",
    },
    runUiLocaleFormat,
  );
  expect(violations.map((item) => item.rule)).toEqual([
    "i18n/implicit-locale-format",
    "i18n/implicit-locale-format",
    "i18n/implicit-locale-format",
  ]);
  expect(
    withFiles(
      { [file]: 'const lang = "ru-RU"; new Date().toLocaleString(lang); new Date().toLocaleDateString("ru-RU");' },
      runUiLocaleFormat,
    ),
  ).toEqual([]);
});

test("paired UI Kit guard fixtures run cleanly", () => {
  expect(runUiKitGuardsFixtures()).toBeGreaterThan(0);
});
