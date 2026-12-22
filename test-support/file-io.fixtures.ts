import { checkFileIo } from "../gates/file-io-gate.ts";
import { assertPass, assertRule, withTempDir } from "../tests/harness.ts";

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
  [BAD, 'export const f = new Bun.Glob("*");'],
  [BAD, 'const b = Bun;\nexport const f = b.file("x");', 2],
  [BAD, 'export const f = (Bun).file("x");'],
  [BAD, 'export const f = globalThis.Bun.file("x");'],
  [BAD, 'export const f = globalThis["Bun"].file("x");'],
  [BAD, 'export const f = globalThis["Bun"]["write"];'],
  [BAD, 'const { write } = Bun;\nexport const w = write;'],
  [BAD, 'export function f({ write } = Bun) { return write; }'],
  [BAD, "let write;\n({ write } = Bun);\nexport { write };", 2],
  [BAD, 'const { write } = globalThis["Bun"];\nexport const w = write;'],
  [BAD, 'import { file, write } from "bun";\nexport const x = [file, write];'],
  [BAD, 'import fs = require("node:fs");\nexport const x = fs;'],
  [BAD, 'export const fs = process.getBuiltinModule("node:fs");'],
  [BAD, 'const p = process;\nexport const fs = p.getBuiltinModule("node:fs");', 2],
  [BAD, 'export const fs = globalThis.require("node:fs");'],
  ["plugins/source/git/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/storage/workspace/src/lock.ts", 'export const f = Bun.file("x");'],
  ["plugins/storage/workspace/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/storage/marketplace/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/interface/web/src/bad.ts", 'export const f = Bun.file("a");'],
  ["plugins/interface/web/src/locale-overlay.ts", 'export const b = Bun.build;'],
  ["plugins/renderer/archify/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/source/worktree/src/bad.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  [
    "plugins/platform/workspace/src/bad.ts",
    'export const w = Bun.write("a", "b");\nexport const f = Bun.file("a");',
    2,
  ],
];

const ALLOWED: readonly Allowed[] = [
  ["plugins/storage/workspace/src/lock.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/storage/workspace/src/state.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/storage/marketplace/src/index.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/storage/marketplace/src/bad.ts", 'import path from "node:path";\nexport const x = path;'],
  [
    "plugins/interface/web/src/locale-overlay.ts",
    'export const f = Bun.file("a");\nexport const x = Bun.semver.order("1.0.0", "1.0.0");',
  ],
  ["plugins/interface/web/src/build-prebuilt.ts", 'export const b = Bun.build({});'],
  ["plugins/ui/theme-default/src/index.ts", 'export const f = Bun.file("font.woff2");'],
  [
    "apps/madarch/src/cli-profile.ts",
    'import fs from "node:fs";\nexport const f = Bun.file("x");\nexport const x = fs;',
  ],
  ["apps/madarch/src/web-input-stamp.ts", 'export const f = Bun.file("x");'],
  ["apps/madarch/src/build-info-macro.ts", 'export const x = Bun.spawnSync(["git", "rev-parse", "HEAD"]);'],
  ["plugins/renderer/archify/src/engine.ts", 'import fs from "node:fs";\nexport const x = fs;'],
  ["plugins/source/worktree/src/index.ts", 'import fs from "node:fs";\nexport const x = fs;'],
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
