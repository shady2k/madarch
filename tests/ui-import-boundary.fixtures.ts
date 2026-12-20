import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiImportBoundary } from "../gates/ui-import-boundary.ts";

const PUBLIC = "@madarch/contract-ui";
const PRIMITIVES = "@madarch/ui-primitives";
const PRIMITIVES_FILE = "../../../../packages/ui-primitives/src/index.ts";
const SEARCH = "plugins/ui/search/src/browser.ts";
const PAIRS = [
  ["web import", 'import { value } from "SPEC";', PRIMITIVES, PUBLIC, "plugins/interface/web/src/browser.ts"],
  ["view type import", 'import type { Props } from "SPEC";', PRIMITIVES, PUBLIC, "plugins/view/home/src/browser.ts"],
  ["namespace", 'import * as controls from "SPEC";', PRIMITIVES, PUBLIC],
  ["re-export", 'export { value } from "SPEC";', PRIMITIVES, PUBLIC],
  ["type re-export", 'export type { Props } from "SPEC";', PRIMITIVES, PUBLIC],
  ["package subpath", 'import "SPEC";', `${PRIMITIVES}/src/index.ts`, PUBLIC],
  ["relative path", 'import "SPEC";', PRIMITIVES_FILE, "./internal.ts"],
  ["require", 'const value = require("SPEC");', PRIMITIVES, PUBLIC],
  ["dynamic import", "const load = () => import(`SPEC`);", PRIMITIVES, PUBLIC],
  ["import type expression", 'type Props = import("SPEC").Props;', PRIMITIVES, PUBLIC],
  ["import equals", 'import controls = require("SPEC");', PRIMITIVES, PUBLIC],
  ["TS path alias", 'import "SPEC";', "#controls", "#contract"],
  ["relative cross-plugin", 'import "SPEC";', "../../tabs/src/index.ts", "./internal.ts"],
  ["named cross-plugin", 'import "SPEC";', "@madarch/plugin-tabs", PUBLIC],
  ["aliased cross-plugin", 'export * from "SPEC";', "#tabs", "#contract"],
  ["navigation", 'import "SPEC";', PRIMITIVES, PUBLIC, "plugins/nav/sidebar/src/browser.ts"],
  ["app", 'import "SPEC";', PRIMITIVES, "@madarch/plugin-tabs", "apps/madarch/src/compose.ts"],
] as const;

function put(root: string, file: string, content: string): void {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function setup(root: string): void {
  const paths = {
    "#controls": ["./packages/ui-primitives/src/index.ts"],
    "#contract": ["./packages/contracts/ui/src/index.ts"],
    "#tabs": ["./plugins/ui/tabs/src/index.ts"],
  } as const;
  put(root, "tsconfig.json", JSON.stringify({ compilerOptions: { moduleResolution: "Bundler", paths } }));
  for (const [file] of Object.values(paths)) put(root, file, "export const value = 0;");
  put(root, "packages/ui-primitives/src/controls.ts", 'export { value } from "./index.ts";');
  put(root, "plugins/ui/search/src/internal.ts", "export const value = 0;");
}

export function runUiImportBoundaryFixtures(): number {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-imports-"));
  try {
    setup(root);
    for (const [name, syntax, blocked, allowed, file = SEARCH] of PAIRS) {
      put(root, file, syntax.replace("SPEC", allowed));
      assert.deepEqual(runUiImportBoundary(root), [], `${name} pass fixture`);
      put(root, file, syntax.replace("SPEC", blocked));
      const violations = runUiImportBoundary(root);
      assert.equal(violations.length, 1, `${name}: ${JSON.stringify(violations)}`);
      assert.deepEqual(
        violations.map((v) => [v.rule, v.file]),
        [["ui-arch/import-boundary", file]],
        name,
      );
      fs.rmSync(path.join(root, file));
    }
    return PAIRS.length;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
