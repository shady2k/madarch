import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiTypography } from "../gates/ui-typography.ts";

const PAGE = "plugins/page/example/src/browser.tsx";
const UI = "plugins/ui/page-header/src/browser.tsx";
const PACKAGE = "packages/example/src/classes.ts";
const HEADING_RULE = "ui-arch/no-handrolled-heading";
const FONT_SIZE_RULE = "ui-arch/no-arbitrary-font-size-token";

const CASES = [
  [PAGE, "<h2>Заголовок</h2>", [HEADING_RULE]],
  [PAGE, "<><h1>Page</h1><h3 /></>", [HEADING_RULE, HEADING_RULE]],
  [PAGE, 'export const SECTION_TITLE_CLS = "m-0 text-h2 font-semibold";', [HEADING_RULE]],
  [PAGE, '<div className="text-[var(--fs-h2)]" />', [FONT_SIZE_RULE]],
  [PACKAGE, "export const SIZE = `sm:!text-[var(--font-size-body,1rem)]`;", [FONT_SIZE_RULE]],
  [UI, '<h2 className="text-[var(--fs-h2)]">Title</h2>', [FONT_SIZE_RULE]],
  ["packages/example/src/theme.css", ".example { @apply text-(--font-size-body); }", [FONT_SIZE_RULE]],
  [PAGE, "// gate-ignore\n<h2>Title</h2>", [HEADING_RULE]],
  [
    PAGE,
    'const Header = context.component("ui.page-header"); <><Header title="Title" /><p className="text-h2 text-body">Body</p></>',
    [],
  ],
  [PAGE, '<p className="text-[var(--ink)]">Body</p>', []],
  [UI, '<h2 className="text-h2">Title</h2>', []],
] as const;

export function runUiTypographyFixtures(): number {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-typography-"));
  try {
    for (const [file, source, expectedRules] of CASES) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
      assert.deepEqual(
        runUiTypography(root).map((violation) => [violation.rule, violation.file]),
        expectedRules.map((rule) => [rule, file]),
        source,
      );
      fs.unlinkSync(target);
    }
    return CASES.length;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
