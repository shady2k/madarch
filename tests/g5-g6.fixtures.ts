import fs from "node:fs";
import path from "node:path";
import { checkG5Integrity } from "../gates/g5.ts";
import { runG6 } from "../gates/g6.ts";
import { assertPass, assertRule, copyBase, runBin, withTempDir } from "./harness.ts";

const makeLines = (n: number): string =>
  Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join("\n") + "\n";

function runG5Pairs(): number {
  const base = copyBase({ "gates/g5.ts": "// base\n" });
  const attacks: Array<[Record<string, string>, string, string]> = [
    [{ ".github/workflows/check.yml": "name: x\n" }, "G5/ci-weakened", "check.yml"],
    [{ "gates/limits.json": base["gates/limits.json"]?.replace("180", "200") ?? "" }, "G5/limit-raised", "limits.json"],
    [
      {
        "eslint.config.js":
          base["eslint.config.js"]?.replace("node_modules/**", 'node_modules/**", "packages/**') ?? "",
      },
      "G5/scope-excluded",
      "eslint.config.js",
    ],
    [
      { "packages/kernel/src/health.ts": "// eslint-disable-next-line\nexport const x = 1;\n" },
      "G5/no-suppression-comment",
      "health.ts",
    ],
  ];
  withTempDir(base, (baseDir) => {
    withTempDir(base, (h) => {
      assertPass(checkG5Integrity(baseDir, h), "G5 clean");
    });
    for (const [f, rule, name] of attacks) {
      withTempDir(copyBase({ "gates/g5.ts": "// h\n", ...f }), (h) => {
        assertRule(checkG5Integrity(baseDir, h), rule, name, rule);
      });
    }
  });
  withTempDir({}, (empty) => {
    withTempDir(base, (h) => {
      assertRule(checkG5Integrity(empty, h), "bootstrap/unattested-base", "g5.ts", "G5 bootstrap");
    });
  });
  return 5;
}

function eslintPair(passCode: string, failCode: string, ruleId: string): void {
  const pkg = { "package.json": '{"type":"module"}\n' };
  withTempDir(copyBase({ ...pkg, "packages/plugin-api/src/f.ts": passCode }), (d) => {
    const r = runBin("eslint", ["packages/plugin-api/src/f.ts", "--max-warnings", "0"], d);
    if (r.status !== 0) throw new Error(`${ruleId} pass failed: ${r.out}`);
  });
  withTempDir(copyBase({ ...pkg, "packages/plugin-api/src/f.ts": failCode }), (d) => {
    const r = runBin("eslint", ["packages/plugin-api/src/f.ts", "--max-warnings", "0"], d);
    if (r.status === 0 || !r.out.includes(ruleId)) throw new Error(`${ruleId} fail missed: ${r.out}`);
  });
}

function runG6SizeAndDepPairs(): number {
  const base = { "gates/limits.json": fs.readFileSync(path.join(process.cwd(), "gates/limits.json"), "utf8") };
  const rows: Array<[string, string, string, string, string]> = [
    [
      "packages/plugin-api/src/ok.ts",
      makeLines(180),
      "packages/plugin-api/src/big.ts",
      makeLines(181),
      "G6/file-lines",
    ],
    ["tests/ok.test.ts", makeLines(240), "tests/big.test.ts", makeLines(241), "G6/test-file-lines"],
    [
      "packages/kernel/src/health.ts",
      makeLines(50),
      "packages/kernel/src/health.ts",
      makeLines(51),
      "G6/kernel-file-lines",
    ],
    [
      "packages/plugin-api/package.json",
      '{"dependencies":{}}\n',
      "packages/plugin-api/package.json",
      '{"dependencies":{"lodash":"4.17.21"}}\n',
      "G6/dep-whitelist",
    ],
  ];
  for (const [pf, pc, ff, fc, rule] of rows) {
    withTempDir({ ...base, [pf]: pc }, (d) => {
      assertPass(runG6(d), `${rule} pass`);
    });
    withTempDir({ ...base, [ff]: fc }, (d) => {
      assertRule(runG6(d), rule, ff.split("/").pop() ?? ff, `${rule} fail`);
    });
  }
  return rows.length;
}

function runG6EslintAndKnip(): number {
  const fn = (n: number): string =>
    `export function f(x: number): number {\n${"  x += 1;\n".repeat(n)}  return x;\n}\n`;
  const cx = (n: number): string =>
    `export function f(x: number): number {\n${Array.from({ length: n }, (_, i) => `  if (x === ${String(i)}) return ${String(i)};`).join("\n")}\n  return 0;\n}\n`;
  eslintPair(fn(37), fn(38), "max-lines-per-function");
  eslintPair(cx(7), cx(8), "complexity");
  eslintPair(
    "export function f(a: boolean, b: boolean, c: boolean): number {\n  if (a) { if (b) { if (c) { return 1; } } }\n  return 0;\n}\n",
    "export function f(a: boolean, b: boolean, c: boolean, d: boolean): number {\n  if (a) { if (b) { if (c) { if (d) { return 1; } } } }\n  return 0;\n}\n",
    "max-depth",
  );
  const kp = {
    "package.json": '{"name":"k","private":true,"type":"module"}\n',
    "knip.json": '{"entry":["src/e.ts!","src/**/*.test.ts"],"project":["src/**/*.ts!"]}\n',
    "src/e.ts": 'import { u } from "./l.ts";\nconsole.log(u);\n',
    "src/l.ts": "export const u = 1;\n",
  };
  withTempDir(kp, (d) => {
    if (runBin("knip", ["--include-entry-exports"], d).status !== 0) throw new Error("knip pass failed");
  });
  withTempDir({ ...kp, "src/l.ts": "export const u = 1;\nexport const dead = 2;\n" }, (d) => {
    const r = runBin("knip", ["--include-entry-exports"], d);
    if (r.status === 0 || !r.out.includes("dead")) throw new Error(`knip dead missed: ${r.out}`);
  });
  withTempDir(
    {
      ...kp,
      "src/l.ts": "export const u = 1;\nexport const tOnly = 2;\n",
      "src/l.test.ts": 'import { tOnly } from "./l.ts";\nconsole.log(tOnly);\n',
    },
    (d) => {
      const r = runBin("knip", ["--production", "--strict", "--include-entry-exports"], d);
      if (r.status === 0 || !r.out.includes("tOnly")) throw new Error(`knip prod missed: ${r.out}`);
    },
  );
  return 5;
}

export function runG5AndG6Fixtures(): number {
  return runG5Pairs() + runG6SizeAndDepPairs() + runG6EslintAndKnip();
}
