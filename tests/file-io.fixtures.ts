import { checkFileIo } from "../gates/file-io-gate.ts";
import { assertPass, assertRule, withTempDir } from "./harness.ts";

const RULE = "G1/direct-file-io";
const BAD = "plugins/platform/marketplace/src/bad.ts";
type Denied = [file: string, code: string, line?: number];
type Allowed = [file: string, code: string];

const DENIED: readonly Denied[] = [
  ["plugins/platform/workspace/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  [BAD, 'import fs from "fs";\nexport const x = fs;'],
  [BAD, 'const fs = require("node:fs");\nexport const x = fs;'],
  [BAD, 'export const fs = import("node:fs");'],
  [BAD, 'export const f = Bun.file("x");'],
  [BAD, 'export const w = Bun.write("x", "y");'],
  [BAD, "const { write } = Bun;\nexport const w = write;"],
  [BAD, 'export const f = globalThis.Bun["file"]("x");'],
  ["plugins/source/git/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  [
    "plugins/platform/workspace/src/bad.ts",
    'export const w = Bun.write("a", "b");\nexport const f = Bun.file("a");',
    2,
  ],
];

const ALLOWED: readonly Allowed[] = [
  [
    "plugins/storage/workspace/src/bad.ts",
    'import fs from "node:fs";\nexport const x = fs;\nexport const f = Bun.file("a");',
  ],
  ["plugins/storage/marketplace/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  [
    "plugins/interface/web/src/bad.ts",
    'import path from "node:path";\nexport const f = Bun.file("a");\nexport const b = Bun.build;',
  ],
  ["plugins/ui/theme-default/src/index.ts", 'export const f = Bun.file("font.woff2");'],
  [
    "apps/madarch/src/cli-profile.ts",
    'import fs from "node:fs";\nexport const f = Bun.file("x");\nexport const x = fs;',
  ],
  ["apps/madarch/src/web-input-stamp.ts", 'export const f = Bun.file("x");'],
  ["apps/madarch/src/build-info-macro.ts", 'export const x = Bun.spawnSync(["git", "rev-parse", "HEAD"]);'],
  ["plugins/renderer/archify/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/source/worktree/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["packages/kernel/src/capabilities.ts", 'export const x = Bun.semver.order("1.0.0", "1.0.0");'],
];

function runDenied(): number {
  for (const [file, code, line = 1] of DENIED) {
    withTempDir({ [file]: code }, (dir) => assertRule(checkFileIo(dir), RULE, file, line, code));
  }
  return DENIED.length;
}

function runAllowed(): number {
  for (const [file, code] of ALLOWED) {
    withTempDir({ [file]: code }, (dir) => assertPass(checkFileIo(dir), code));
  }
  return ALLOWED.length;
}

export function runFileIoFixtures(): number {
  return runDenied() + runAllowed();
}
