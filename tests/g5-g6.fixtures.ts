import { BOOTSTRAP_ROOT, checkG5Integrity } from "../gates/g5.ts";
import { runG6 } from "../gates/g6.ts";
import { runG5G6PolicyFixtures } from "./g5-g6-policy.fixtures.ts";
import * as H from "./harness.ts";

const ml = (n: number): string =>
  Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join("\n") + "\n";
const jsx = (n: number): string => `export const V = () => <Box />;\n${n > 1 ? ml(n - 1) : ""}`;
const [API, K, PA] = ["packages/plugin-api/src", "packages/kernel/src", "plugins/data/a/src"];
const [PKG, CI, DC] = ["packages/plugin-api/package.json", ".github/workflows/check.yml", ".dependency-cruiser.cjs"];
const [ES, L] = ["eslint.config.js", "gates/limits.json"];
const K920 =
  "bootstrap:80,supervisor:110,activation:180,lifecycle:115,composition:165,capabilities:80,health:50,observability:70,tracing:70";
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
  const base = H.copyBase({ "gates/g5.ts": "// b\n", "tests/run-fixtures.ts": "// f\n" });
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
function runG6SizeAndDepPairs(): number {
  const k920 = Object.fromEntries(
    K920.split(",")
      .map((s) => s.split(":"))
      .map(([n, c]) => [`${K}/${n ?? ""}.ts`, ml(Number(c))]),
  );
  const api = (b: number) => ({ [`${API}/a.ts`]: ml(180), [`${API}/b.ts`]: ml(b) });
  const dBad = '{"devDependencies":{"lodash":"4.17.21"}}\n';
  const rows: Array<[Record<string, string>, Record<string, string>, string, string, number]> = [
    [{ [`${API}/ok.ts`]: ml(180) }, { [`${API}/big.mts`]: ml(181) }, "G6/file-lines", `${API}/big.mts`, 181],
    [{ [`${PA}/ok.tsx`]: jsx(180) }, { [`${PA}/big.tsx`]: jsx(181) }, "G6/file-lines", `${PA}/big.tsx`, 181],
    [{ [`${PA}/ok.tsx`]: jsx(1) }, { [`${PA}/bad.jsx`]: jsx(1) }, "G6/unsupported-format", `${PA}/bad.jsx`, 1],
    [{ "tests/ok.test.ts": ml(240) }, { "tests/big.test.ts": ml(241) }, "G6/test-file-lines", "tests/big.test.ts", 241],
    [{ [`${K}/health.ts`]: ml(50) }, { [`${K}/health.ts`]: ml(51) }, "G6/kernel-file-lines", `${K}/health.ts`, 51],
    [k920, { ...k920, [`${K}/observability.ts`]: ml(71) }, "G6/kernel-total-lines", "packages/kernel", 1],
    [api(70), api(71), "G6/plugin-api-total-lines", "packages/plugin-api", 1],
    [{ [PKG]: '{"dependencies":{}}\n' }, { [PKG]: dBad }, "G6/dep-whitelist", PKG, 1],
  ];
  let pairs = 0;
  for (const [pf, ff, r, f, l] of rows) {
    pairs += H.runPair(
      () => H.withTempDir(H.copyBase(pf), (d) => H.assertPass(runG6(d, null), `${r} pass`)),
      () => H.withTempDir(H.copyBase(ff), (d) => H.assertRule(runG6(d, null), r, f, l, `${r} fail`)),
    );
  }
  const ok = { "tests/ok.test.ts": "export const x = 1;\n" };
  pairs += H.runPair(
    () => H.withTempDir(H.copyBase({}), (d) => H.assertPass(runG6(d, H.initGitBase(d, ok)), "G6/missing-base pass")),
    () => H.withTempDir(H.copyBase({}), (d) => H.assertRule(runG6(d), "G6/missing-base-ref", "git-diff", 1, "base")),
  );
  return pairs;
}
function runG6GitDiffPairs(): number {
  const mkN = (n: number): Record<string, string> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`tests/f${String(i)}.test.ts`, "export const x = 1;\n"]));
  const p = (c: number) => ({ [`${PA}/a.ts`]: ml(180), [`${PA}/b.ts`]: ml(180), [`${PA}/c.ts`]: ml(c) });
  const tx = (c: number) => ({ [`${PA}/a.tsx`]: jsx(180), [`${PA}/b.tsx`]: jsx(180), [`${PA}/c.tsx`]: jsx(c) });
  const t = (c: number) => ({ "tests/a.test.ts": ml(240), "tests/b.test.ts": ml(240), "tests/c.test.ts": ml(c) });
  const cases: Array<[Record<string, string>, Record<string, string>, string]> = [
    [p(40), p(41), "G6/pr-prod-lines"],
    [tx(40), tx(41), "G6/pr-prod-lines"],
    [t(170), t(171), "G6/pr-diff-lines"],
    [mkN(16), mkN(17), "G6/pr-diff-files"],
  ];
  let pairs = 0;
  for (const [pf, ff, r] of cases) {
    pairs += H.runPair(
      () => H.withTempDir(H.copyBase({}), (d) => H.assertPass(runG6(d, H.initGitBase(d, pf)), `${r} pass`)),
      () =>
        H.withTempDir(H.copyBase({}), (d) =>
          H.assertWarn(runG6(d, H.initGitBase(d, ff)), r, "git-diff", 1, `${r} warn`),
        ),
    );
  }
  return pairs;
}
function runG6JsxBudgetPairs(): number {
  const jx = (c: number) => ({ [`${PA}/a.jsx`]: jsx(180), [`${PA}/b.jsx`]: jsx(180), [`${PA}/c.jsx`]: jsx(c) });
  const nf = (vs: ReturnType<typeof runG6>) => vs.filter((v) => v.rule !== "G6/unsupported-format");
  const size = H.runPair(
    () => H.withTempDir(H.copyBase({ [`${PA}/ok.jsx`]: jsx(180) }), (d) => H.assertPass(nf(runG6(d, null)), "jsx 180")),
    () =>
      H.withTempDir(H.copyBase({ [`${PA}/big.jsx`]: jsx(181) }), (d) =>
        H.assertRule(runG6(d, null), "G6/file-lines", `${PA}/big.jsx`, 181, "jsx 181"),
      ),
  );
  const diff = H.runPair(
    () => H.withTempDir(H.copyBase({}), (d) => H.assertPass(nf(runG6(d, H.initGitBase(d, jx(40)))), "jsx 400")),
    () =>
      H.withTempDir(H.copyBase({}), (d) =>
        H.assertWarn(nf(runG6(d, H.initGitBase(d, jx(41)))), "G6/pr-prod-lines", "git-diff", 1, "jsx 401"),
      ),
  );
  return size + diff;
}
function eslintPair(passCode: string, failCode: string, ruleId: string, line: number, rel = `${API}/f.ts`): number {
  const args = [rel, "--format", "json", "--max-warnings", "0"];
  return H.runPair(
    () =>
      H.withTempDir(H.copyBase({ [rel]: passCode }), (d) =>
        H.assertBinPass(H.runBin("eslint", args, d), `${ruleId} pass`),
      ),
    () =>
      H.withTempDir(H.copyBase({ [rel]: failCode }), (d) =>
        H.assertEslint(H.runBin("eslint", args, d), rel, ruleId, line),
      ),
  );
}
function runEslintFixtures(): H.FixtureCounts {
  const fn = (n: number): string =>
    `export function f(x: number): number {\n${"  x += 1;\n".repeat(n)}  return x;\n}\n`;
  const cx = (n: number): string =>
    `export function f(x: number): number {\n${Array.from({ length: n }, (_, i) => `  if (x === ${String(i)}) return ${String(i)};`).join("\n")}\n  return 0;\n}\n`;
  const dp = (n: number): string =>
    `export function f(a: boolean[]): number {\n  ${Array.from({ length: n }, (_, i) => `if (a[${String(i)}]) { `).join("")}return 1;${" }".repeat(n)}\n  return 0;\n}\n`;
  const b = "const B = (p: { s: string }): string => p.s;\n";
  const txOk = `${b}export const V = async (f: () => Promise<void>): Promise<unknown> => { await f(); return <B s="a" />; };\n`;
  const txBad = `${b}export const V = (f: () => Promise<void>): unknown => { f(); return <B s="a" />; };\n`;
  const pairs =
    eslintPair(fn(37), fn(38), "max-lines-per-function", 1) +
    eslintPair(cx(7), cx(8), "complexity", 1) +
    eslintPair(dp(3), dp(4), "max-depth", 2) +
    eslintPair(txOk, txBad, "@typescript-eslint/no-floating-promises", 2, `${API}/v.tsx`);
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
function runKnipFixtures(): number {
  const tsx = 'const B = (p: { s: string }): string => p.s;\nexport const V = (): unknown => <B s="a" />;\n';
  const [vx, ox] = [`${API}/view.tsx`, `${API}/orphan.tsx`];
  const kp = H.copyBase({
    "gates/run.ts": "export {};\n",
    "tests/run-fixtures.ts": "export {};\n",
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
export function runG5AndG6Fixtures(): H.FixtureCounts {
  const es = runEslintFixtures();
  const g6 = runG6SizeAndDepPairs() + runG6GitDiffPairs() + runG6JsxBudgetPairs();
  return { pairs: runG5Pairs() + g6 + runG5G6PolicyFixtures() + es.pairs + runKnipFixtures(), guards: es.guards };
}
