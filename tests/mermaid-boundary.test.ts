import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkMermaidBoundary } from "../gates/mermaid-boundary.ts";

const prefix = "plugins/renderer/mermaid/src/";
const runtime = {
  [prefix + "index.ts"]: 'import "./worker-client.ts";',
  [prefix + "worker-client.ts"]: [
    "function spawnWorker() {",
    'const entry = new URL("./engine.ts", import.meta.url);',
    'if (entry.pathname.startsWith("/$bunfs/")) entry.pathname = "/$bunfs/root/plugins/renderer/mermaid/src/engine.js";',
    "return new Worker(entry);",
    "}",
  ].join("\n"),
  [prefix + "engine.ts"]: 'import "./worker-dom.ts"; import "mermaid";',
  [prefix + "worker-dom.ts"]: 'import "@happy-dom/global-registrator";',
  [prefix + "browser.ts"]: 'import "mermaid";',
  "tests/dom.ts": 'import "@happy-dom/global-registrator";',
};

function check(overrides: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "mermaid-boundary-"));
  const files = { ...runtime, ...overrides };
  try {
    for (const [file, content] of Object.entries(files)) {
      const target = join(root, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    return checkMermaidBoundary(root, Object.keys(files)).map((violation) => violation.message);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void test("Mermaid's fixed Worker and separate browser imports pass the boundary", () => {
  assert.deepEqual(check(), []);
});

void test("private Worker and DOM cannot enter the server graph through imports or re-exports", () => {
  assert.match(check({ [prefix + "index.ts"]: 'import "./engine.ts";' }).join(), /Private Mermaid entry/);
  assert.match(
    check({
      [prefix + "index.ts"]: 'import "./bridge.ts";',
      [prefix + "bridge.ts"]: 'export * from "./browser.ts";',
    }).join(),
    /Server entry reaches .*browser/,
  );
  assert.match(check({ [prefix + "bridge.ts"]: 'export * from "./engine.ts";' }).join(), /Private Mermaid entry/);
});

void test("generator ambient dependencies, unfixed launches and production test helpers fail the boundary", () => {
  assert.match(check({ [prefix + "text.ts"]: "document.createElement('div');" }).join(), /Generator ambient/);
  assert.match(check({ [prefix + "erd.ts"]: "new Worker(source);" }).join(), /Only the fixed/);
  assert.match(check({ "apps/fake/src/index.ts": 'import "../../../tests/dom.ts";' }).join(), /Private Mermaid entry/);
});
