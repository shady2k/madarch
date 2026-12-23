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

void test("bare DOM packages cannot be imported or re-exported by the server graph", () => {
  for (const pkg of ["mermaid", "dompurify", "@happy-dom/global-registrator"]) {
    assert.ok(check({ [prefix + "index.ts"]: `import "${pkg}";` }).includes(`Server entry reaches ${pkg}`));
    const messages = check({
      [prefix + "index.ts"]: 'import "./bridge.ts";',
      [prefix + "bridge.ts"]: `export * from "${pkg}";`,
    });
    assert.ok(messages.includes(`Server entry reaches ${pkg}`));
  }
});

void test("generator globals are checked by symbol and local names are legal", () => {
  assert.match(
    check({ [prefix + "text.ts"]: "navigator.userAgent;" }).join(),
    /Generator ambient dependency: navigator/,
  );
  assert.match(
    check({ [prefix + "text.ts"]: "globalThis.navigator.userAgent;" }).join(),
    /Generator ambient dependency: globalThis/,
  );
  assert.deepEqual(
    check({ [prefix + "text.ts"]: "export {}; const navigator = { userAgent: 'local' }; navigator.userAgent;" }),
    [],
  );
});

const workerClient = "plugins/renderer/mermaid/src/worker-client.ts";
const fixed = runtime[workerClient];
assert.ok(fixed);
for (const extra of [
  "const W = Worker; new W(entry);",
  "Reflect.construct(Worker, [entry]);",
  'new globalThis["Worker"](entry);',
  "new globalThis.SharedWorker(entry);",
  'const { "Worker": W } = globalThis; new W(entry);',
  "function extra(entry: URL) { return new Worker(entry); }",
  "class OtherWorker extends Worker {}",
]) {
  void test(`Worker value reference is rejected: ${extra}`, () => {
    assert.match(check({ [workerClient]: `${fixed}\n${extra}` }).join(), /Only the fixed/);
  });
}

void test("only the fixed Worker constructor may run and type references are legal", () => {
  assert.match(
    check({ [workerClient]: fixed.replace("spawnWorker()", "spawnWorker(url: URL)") }).join(),
    /Only the fixed/,
  );
  assert.match(
    check({ [workerClient]: fixed.replace("new Worker(entry)", "new Worker(input.path)") }).join(),
    /Only the fixed/,
  );
  assert.deepEqual(check({ [workerClient]: `${fixed}\ntype Instance = Worker; type Ctor = typeof SharedWorker;` }), []);
});

void test("fixed launch rejects shadowed URL and Worker constructors", () => {
  for (const shadow of [
    "const URL = class { pathname = '/somewhere-else'; };",
    "class Worker { constructor(_entry: URL) {} }",
    "declare const URL: typeof globalThis.URL;",
  ]) {
    const messages = check({ [workerClient]: `export {};\n${shadow}\n${fixed}` });
    assert.ok(messages.includes("Expected exactly one fixed Worker entry and launch"), shadow);
  }
});
