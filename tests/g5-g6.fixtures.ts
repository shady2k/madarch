import { BOOTSTRAP_ROOT, checkG5Integrity } from "../gates/g5.ts";
import { runG5G6PolicyFixtures } from "./g5-g6-policy.fixtures.ts";
import { runG6SizeFixtures } from "./g6-size.fixtures.ts";
import * as H from "./harness.ts";
import { eslintPair, runGlobalOutputPairs } from "./output.fixtures.ts";
import { withSharedEslint, type LintFn } from "./tool-runners.ts";

const [API, K] = ["packages/plugin-api/src", "packages/kernel/src"];
const [CI, DC] = [".github/workflows/check.yml", ".dependency-cruiser.cjs"];
const [ES, L] = ["eslint.config.js", "gates/limits.json"];
function runG5BasePairs(base: Record<string, string>): number {
  let pairs = 0;
  const bases: Array<[string, string]> = [
    [BOOTSTRAP_ROOT, "bootstrap/unattested-base"],
    ["1".repeat(40), "G5/untrusted-base"],
  ];
  H.withTempDir(base, (bd) => {
    H.withTempDir({}, (e) => {
      H.withTempDir(base, (h) => {
        for (const [sha, rule] of bases) {
          pairs += H.runPair(
            () => H.assertPass(checkG5Integrity(bd, h, sha), `${rule} pass`),
            () => H.assertRule(checkG5Integrity(e, h, sha), rule, "gates/g5.ts", 1, `${rule} fail`),
          );
        }
      });
    });
  });
  return pairs;
}
function runG5Pairs(): number {
  const base = H.copyBase({
    "gates/g5.ts": "// b\n",
    "tests/run-fixtures.ts": "// f\n",
    "tests/g5-g6.fixtures.ts": "// original pairs\n",
  });
  const rep = (k: string, x: string, y: string): Record<string, string> => ({ [k]: (base[k] ?? "").replace(x, y) });
  const [kh, kx, sc] = [`${K}/health.ts`, `${K}/view.tsx`, "G5/no-suppression-comment"];
  const [khBad, khOk] = ["// eslint-disable-next-line\nexport const x = 1;\n", "// clean\nexport const x = 1;\n"];
  const [kxBad, kxOk] = [
    "export const V = () => <Box>{/* eslint-disable-next-line */}</Box>;\n",
    "export const V = () => <Box>{/* clean */}</Box>;\n",
  ];
  const attacks: Array<[Record<string, string>, string, string, Record<string, string>?]> = [
    [{ [CI]: "name: x\n" }, "G5/ci-weakened", CI],
    [rep(L, "180", "200"), "G5/limit-raised", L, rep(L, "180", "170")],
    [rep(L, '"plugins/*/*": [],', '"plugins/*/*": [], "plugins/data/x": ["pg"],'), "G5/limit-raised", L],
    ...["no-restricted-globals", "no-restricted-properties"].map((rule): [Record<string, string>, string, string] => [
      rep(ES, `"${rule}": [\n        "error",`, `"${rule}": [\n        "off",`),
      "G5/rule-weakened",
      ES,
    ]),
    [{ "tests/g5-g6.fixtures.ts": "// removed output pairs\n" }, "G5/fixture-weakened", "tests/g5-g6.fixtures.ts"],
    [rep(ES, "node_modules/**", 'node_modules/**", "packages/**'), "G5/scope-excluded", ES],
    [rep(DC, 'err("no-circular", {}, { circular: true }),', ""), "G5/rule-weakened", DC],
    [{ "tests/run-fixtures.ts": "// w\n" }, "G5/fixture-weakened", "tests/run-fixtures.ts"],
    [{ [kh]: khBad }, sc, kh, { [kh]: khOk }],
    [{ [kx]: kxBad }, sc, kx, { [kx]: kxOk }],
  ];
  let pairs = 0;
  H.withTempDir(base, (bd) => {
    for (const [ff, r, file, pf] of attacks) {
      pairs += H.runPair(
        () => H.withTempDir({ ...base, ...pf }, (h) => H.assertPass(checkG5Integrity(bd, h), `${r} pass`)),
        () => H.withTempDir({ ...base, ...ff }, (h) => H.assertRule(checkG5Integrity(bd, h), r, file, 1, `${r} fail`)),
      );
    }
  });
  return pairs + runG5BasePairs(base);
}
async function runOutputPairs(lint: LintFn): Promise<number> {
  const plugin = "plugins/fill/example/src/output.ts";
  const kernel = `${K}/output.ts`;
  const host = "apps/madarch/src/main.ts";
  const globals = "no-restricted-globals";
  const properties = "no-restricted-properties";
  const log = "declare const ctx: { log: { log(message: string): void } };\n";
  const trace = "declare const ctx: { withSpan(name: string, run: () => void): void };\n";
  const bun =
    "declare const Bun: { stdout: object; stderr: object; write(dest: string | object, data: string): Promise<number> };\n";
  const stdout = 'process.stdout.write("event");\n';
  const stderr = 'const stream = process["stderr"];\nstream.write("event");\n';
  const write = 'await Bun.write("report.txt", "event");\n';
  return (
    (await eslintPair(lint, log + 'ctx.log.log("event");\n', log + 'console.info("event");\n', globals, 2, plugin)) +
    (await eslintPair(
      lint,
      trace + 'ctx.withSpan("task", () => {});\n',
      trace + 'ctx.withSpan("task", () => { globalThis["console"].info("event"); });\n',
      globals,
      2,
      kernel,
    )) +
    (await eslintPair(lint, stdout, stdout, properties, 1, plugin, host)) +
    (await eslintPair(
      lint,
      'declare const writeLine: (line: string) => void;\nwriteLine("event");\n',
      'console.log("event");\n',
      globals,
      1,
      "plugins/platform/telemetry/src/index.ts",
    )) +
    (await eslintPair(lint, stderr, stderr, properties, 1, kernel, host)) +
    (await eslintPair(lint, bun + write, bun + 'await Bun.write(Bun["stdout"], "event");\n', properties, 2, plugin)) +
    (await eslintPair(lint, bun + write, bun + 'await Bun.write(Bun.stderr, "event");\n', properties, 2, kernel)) +
    (await runOutputAliasPairs(lint, bun, plugin, kernel, host)) +
    (await runGlobalOutputPairs(lint, plugin, kernel))
  );
}
async function runOutputAliasPairs(
  lint: LintFn,
  bun: string,
  plugin: string,
  kernel: string,
  host: string,
): Promise<number> {
  const rule = "madarch/no-indirect-output";
  const processAlias =
    "export {};\ndeclare const process: { cwd(): string; stdout: { write(value: string): void } };\nconst runtime = process;\n";
  const bunAlias = bun + "const runtime = Bun;\n";
  const processOutput = processAlias + 'runtime.stdout.write("event");\n';
  const bunOutput = bunAlias + 'await runtime.write(runtime["stderr"], "event");\n';
  return (
    (await eslintPair(lint, processAlias + "runtime.cwd();\n", processOutput, rule, 4, plugin)) +
    (await eslintPair(lint, bunAlias + 'await runtime.write("report.txt", "event");\n', bunOutput, rule, 3, kernel)) +
    (await eslintPair(lint, processOutput, processOutput, rule, 4, kernel, host))
  );
}
async function runEslintFixtures(): Promise<H.FixtureCounts> {
  const fn = (n: number): string =>
    `export function f(x: number): number {\n${"  x += 1;\n".repeat(n)}  return x;\n}\n`;
  const cx = (n: number): string =>
    `export function f(x: number): number {\n${Array.from({ length: n }, (_, i) => `  if (x === ${String(i)}) return ${String(i)};`).join("\n")}\n  return 0;\n}\n`;
  const dp = (n: number): string =>
    `export function f(a: boolean[]): number {\n  ${Array.from({ length: n }, (_, i) => `if (a[${String(i)}]) { `).join("")}return 1;${" }".repeat(n)}\n  return 0;\n}\n`;
  const b = "const B = (p: { s: string }): string => p.s;\n";
  const txOk = `${b}export const V = async (f: () => Promise<void>): Promise<unknown> => { await f(); return <B s="a" />; };\n`;
  const txBad = `${b}export const V = (f: () => Promise<void>): unknown => { f(); return <B s="a" />; };\n`;
  const pairs = await withSharedEslint(
    async (lint) =>
      (await eslintPair(lint, fn(37), fn(38), "max-lines-per-function", 1)) +
      (await eslintPair(lint, cx(7), cx(8), "complexity", 1)) +
      (await eslintPair(lint, dp(3), dp(4), "max-depth", 2)) +
      (await eslintPair(lint, txOk, txBad, "@typescript-eslint/no-floating-promises", 2, `${API}/v.tsx`)) +
      (await runOutputPairs(lint)),
  );
  return { pairs, guards: runParseErrorGuard() };
}
export function runParseErrorGuard(overrides: Record<string, string> = {}): number {
  const rel = `${API}/bad.ts`;
  let guards = 0;
  H.withTempDir(H.copyBase({ [rel]: "export function broken( {\n", ...overrides }), (d) => {
    const res = H.runBin("eslint", [rel, "--format", "json"], d);
    if (res.status !== 1) throw new Error(`Parse error fixture expected exit 1, got ${String(res.status)}`);
    type M = { fatal?: boolean; ruleId: string | null };
    const rep = JSON.parse(res.stdout) as Array<{ filePath: string; messages: M[] }>;
    const isFatal = (m: M): boolean => m.fatal === true && m.ruleId === null;
    if (!rep.some((f) => f.filePath.endsWith(rel) && f.messages.some(isFatal))) {
      throw new Error(`Expected fatal parser diagnostic for ${rel}: ${res.stdout}`);
    }
    let rejected = false;
    try {
      H.assertEslint(res, rel, "complexity", 1);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error("Parse error must not match rule");
    guards += 1;
  });
  return guards;
}
const KNIP_GATES = 'import p from "postcss";import s from "postcss-selector-parser";export const G=[p,s];\n';
const KNIP_TESTS =
  'import {GlobalRegistrator as G} from "@happy-dom/global-registrator";import R from "react";import {createRoot as C} from "react-dom/client";export const T=[G,R,C];\n';
function runKnipFixtures(): number {
  const tsx = 'const B = (p: { s: string }): string => p.s;\nexport const V = (): unknown => <B s="a" />;\n';
  const [vx, ox] = [`${API}/view.tsx`, `${API}/orphan.tsx`];
  const kp = H.copyBase({
    "gates/run.ts": KNIP_GATES,
    "tests/run-fixtures.ts": KNIP_TESTS,
    [`${API}/index.ts`]:
      'import type { Pool } from "@types/pg";\nimport type { ReactNode } from "@types/react";\nimport type { Root } from "@types/react-dom/client";\nimport { u } from "./lib.ts";\nimport { V } from "./view.tsx";\nexport const P = (x?: Pool, r?: ReactNode, d?: Root): unknown[] => [x, r, d, u, V];\n',
    [`${API}/lib.ts`]: "export const u = 1;\n",
    [vx]: tsx,
    "apps/madarch/src/main.ts": `import { P } from "../../../${API}/index.ts";\nconsole.log(P);\n`,
  });
  const kArgs = ["--include-entry-exports", "--reporter", "json"];
  const pArgs = ["--production", "--strict", ...kArgs];
  const prodFail = {
    ...kp,
    [`${API}/lib.ts`]: "export const u = 1;\nexport const tOnly = 2;\n",
    "tests/t.test.ts": `import { tOnly } from "../${API}/lib.ts";\nconsole.log(tOnly);\n`,
  };
  const run = (f: Record<string, string>, a: string[], fn: (r: ReturnType<typeof H.runBin>) => unknown) =>
    H.withTempDir(f, (d) => fn(H.runBin("knip", a, d)));
  return (
    H.runPair(
      () => run(kp, kArgs, (r) => H.assertBinPass(r, "knip pass")),
      () => run({ ...kp, [vx]: `${tsx}export const dead = 2;\n` }, kArgs, (r) => H.assertKnip(r, vx, "dead")),
    ) +
    H.runPair(
      () => run(kp, pArgs, (r) => H.assertBinPass(r, "knip prod pass")),
      () =>
        H.withTempDir(prodFail, (d) => {
          H.assertBinPass(H.runBin("knip", kArgs, d), "knip default allows test-only");
          H.assertKnip(H.runBin("knip", pArgs, d), `${API}/lib.ts`, "tOnly");
        }),
    ) +
    H.runPair(
      () => run(kp, pArgs, (r) => H.assertBinPass(r, "knip prod tsx pass")),
      () => run({ ...kp, [ox]: tsx }, pArgs, (r) => H.assertKnipFile(r, ox)),
    )
  );
}
export async function runG5AndG6Fixtures(): Promise<H.FixtureCounts> {
  const es = await runEslintFixtures();
  const g6 = runG6SizeFixtures();
  return { pairs: runG5Pairs() + g6 + runG5G6PolicyFixtures() + es.pairs + runKnipFixtures(), guards: es.guards };
}
