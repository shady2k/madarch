import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ICON_REGISTRY_FILE, runUiIcons } from "../gates/ui-icons.ts";

function writeFixture(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function makeFixtureRoot(files: Readonly<Record<string, string>>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ui-icons-gate-"));
  writeFixture(
    root,
    ICON_REGISTRY_FILE,
    `const ICONS: Readonly<Record<string, unknown>> = {\n  bot: {},\n  settings: {},\n};\n`,
  );
  for (const [rel, content] of Object.entries(files)) {
    writeFixture(root, rel, content);
  }
  return root;
}

function testUnknownIconsCaught(): void {
  const root = makeFixtureRoot({
    "plugins/page/demo/src/sections.ts": `export const SECTIONS = [{ id: "ok", icon: "bot" }, { id: "bad", icon: "missing-bot" }];\n`,
    "plugins/page/demo/src/browser.tsx": `export const view = () => <Button icon="missing-prop" />;\n`,
    "plugins/ui/demo/src/browser.tsx": `export const glyph = () => <Icon name="missing-glyph" size={16} />;\n`,
  });
  try {
    expect(runUiIcons(root)).toEqual([
      {
        rule: "ui/unknown-icon",
        file: "plugins/page/demo/src/browser.tsx",
        line: 1,
        message: `Icon "missing-prop" is not registered in ${ICON_REGISTRY_FILE}`,
      },
      {
        rule: "ui/unknown-icon",
        file: "plugins/page/demo/src/sections.ts",
        line: 1,
        message: `Icon "missing-bot" is not registered in ${ICON_REGISTRY_FILE}`,
      },
      {
        rule: "ui/unknown-icon",
        file: "plugins/ui/demo/src/browser.tsx",
        line: 1,
        message: `Icon "missing-glyph" is not registered in ${ICON_REGISTRY_FILE}`,
      },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testMissingRegistry(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ui-icons-missing-"));
  try {
    expect(runUiIcons(root).map((v) => v.rule)).toEqual(["ui/icon-registry-missing"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("ui icons gate", () => {
  test("passes on the repository with all icon literals registered", () => {
    expect(runUiIcons(process.cwd())).toEqual([]);
  });
  test("catches unknown icons in section metadata, JSX icon prop, and <Icon name=... />", testUnknownIconsCaught);
  test("reports missing icon registry", testMissingRegistry);
});
