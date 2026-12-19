import { BOOTSTRAP_ROOT, checkG5Integrity } from "../gates/g5.ts";
import { runG6 } from "../gates/g6.ts";
import * as H from "./harness.ts";

const ml = (n: number): string =>
  Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join("\n") + "\n";
const [API, K, PKG] = ["packages/plugin-api/src", "packages/kernel/src", "packages/plugin-api/package.json"];
const [CI, DC] = [".github/workflows/check.yml", ".dependency-cruiser.cjs"];
const [ES, L] = ["eslint.config.js", "gates/limits.json"];
const K750 =
  "bootstrap:60,supervisor:110,activation:150,lifecycle:100,composition:130,capabilities:80,health:50,observability:70";
function runG5Pairs(): number {
  const base = H.copyBase({ "gates/g5.ts": "// b\n", "tests/run-fixtures.ts": "// f\n" });
  const rep = (k: string, x: string, y: string): Record<string, string> => ({ [k]: (base[k] ?? "").replace(x, y) });
  const kh = `${K}/health.ts`;
  const attacks: Array<[Record<string, string>, string, string]> = [
    [{ [CI]: "name: x\n" }, "G5/ci-weakened", CI],
    [rep(L, "180", "200"), "G5/limit-raised", L],
    [rep(L, '"plugins/*": [],', '"plugins/*": [], "plugins/x": ["pg"],'), "G5/limit-raised", L],
    [rep(ES, "node_modules/**", 'node_modules/**", "packages/**'), "G5/scope-excluded", ES],
    [rep(DC, 'err("no-circular", {}, { circular: true }),', ""), "G5/rule-weakened", DC],
    [{ "tests/run-fixtures.ts": "// w\n" }, "G5/fixture-weakened", "tests/run-fixtures.ts"],
    [{ [kh]: "// eslint-disable-next-line\nexport const x = 1;\n" }, "G5/no-suppression-comment", kh],
  ];
  H.withTempDir(base, (bd) => {
    H.withTempDir(base, (h) => H.assertPass(checkG5Integrity(bd, h), "G5 clean"));
    for (const [f, r, file] of attacks)
      H.withTempDir({ ...base, ...f }, (h) => H.assertRule(checkG5Integrity(bd, h), r, file, 1, r));
  });
  H.withTempDir({}, (e) => {
    H.withTempDir(base, (h) => {
      H.assertRule(checkG5Integrity(e, h, BOOTSTRAP_ROOT), "bootstrap/unattested-base", "gates/g5.ts", 1, "boot");
      H.assertRule(checkG5Integrity(e, h, "1".repeat(40)), "G5/untrusted-base", "gates/g5.ts", 1, "untrusted");
    });
  });
  return attacks.length + 2;
}
function runG6SizeAndDepPairs(): number {
  const k750 = Object.fromEntries(
    K750.split(",")
      .map((s) => s.split(":"))
      .map(([n, c]) => [`${K}/${n ?? ""}.ts`, ml(Number(c))]),
  );
  const api = (b: number) => ({ [`${API}/a.ts`]: ml(180), [`${API}/b.ts`]: ml(b) });
  const dBad = '{"devDependencies":{"lodash":"4.17.21"}}\n';
  const pairs: Array<[Record<string, string>, Record<string, string>, string, string, number]> = [
    [{ [`${API}/ok.ts`]: ml(180) }, { [`${API}/big.mts`]: ml(181) }, "G6/file-lines", `${API}/big.mts`, 181],
    [{ "tests/ok.test.ts": ml(240) }, { "tests/big.test.ts": ml(241) }, "G6/test-file-lines", "tests/big.test.ts", 241],
    [{ [`${K}/health.ts`]: ml(50) }, { [`${K}/health.ts`]: ml(51) }, "G6/kernel-file-lines", `${K}/health.ts`, 51],
    [k750, { ...k750, [`${K}/health.ts`]: ml(51) }, "G6/kernel-total-lines", "packages/kernel", 1],
    [api(70), api(71), "G6/plugin-api-total-lines", "packages/plugin-api", 1],
    [{ [PKG]: '{"dependencies":{}}\n' }, { [PKG]: dBad }, "G6/dep-whitelist", PKG, 1],
  ];
  for (const [pf, ff, r, f, l] of pairs) {
    H.withTempDir(H.copyBase(pf), (d) => H.assertPass(runG6(d, null), `${r} pass`));
    H.withTempDir(H.copyBase(ff), (d) => H.assertRule(runG6(d, null), r, f, l, `${r} fail`));
  }
  H.withTempDir(H.copyBase({}), (d) => H.assertRule(runG6(d), "G6/missing-base-ref", "git-diff", 1, "missing base"));
  return pairs.length + 1;
}
function runG6GitDiffPairs(): number {
  const mkN = (n: number): Record<string, string> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`tests/f${String(i)}.test.ts`, "export const x = 1;\n"]));
  const p = (c: number) => ({
    "plugins/a/src/a.ts": ml(180),
    "plugins/a/src/b.ts": ml(180),
    "plugins/a/src/c.ts": ml(c),
  });
  const t = (c: number) => ({ "tests/a.test.ts": ml(240), "tests/b.test.ts": ml(240), "tests/c.test.ts": ml(c) });
  const cases: Array<[Record<string, string>, Record<string, string>, string]> = [
    [p(40), p(41), "G6/pr-prod-lines"],
    [t(170), t(171), "G6/pr-diff-lines"],
    [mkN(16), mkN(17), "G6/pr-diff-files"],
  ];
  for (const [pf, ff, r] of cases) {
    H.withTempDir(H.copyBase({}), (d) => H.assertPass(runG6(d, H.initGitBase(d, pf)), `${r} pass`));
    H.withTempDir(H.copyBase({}), (d) => H.assertRule(runG6(d, H.initGitBase(d, ff)), r, "git-diff", 1, `${r} fail`));
  }
  return cases.length;
}
function eslintPair(passCode: string, failCode: string, ruleId: string, line: number): void {
  const rel = `${API}/f.ts`;
  const args = [rel, "--format", "json", "--max-warnings", "0"];
  H.withTempDir(H.copyBase({ [rel]: passCode }), (d) => {
    const r = H.runBin("eslint", args, d);
    if (r.status !== 0) throw new Error(`${ruleId} pass: ${r.stdout}${r.stderr}`);
  });
  H.withTempDir(H.copyBase({ [rel]: failCode }), (d) => H.assertEslint(H.runBin("eslint", args, d), rel, ruleId, line));
}
function runEslintFixtures(): number {
  const fn = (n: number): string =>
    `export function f(x: number): number {\n${"  x += 1;\n".repeat(n)}  return x;\n}\n`;
  const cx = (n: number): string =>
    `export function f(x: number): number {\n${Array.from({ length: n }, (_, i) => `  if (x === ${String(i)}) return ${String(i)};`).join("\n")}\n  return 0;\n}\n`;
  const dp = (n: number): string =>
    `export function f(a: boolean[]): number {\n  ${Array.from({ length: n }, (_, i) => `if (a[${String(i)}]) { `).join("")}return 1;${" }".repeat(n)}\n  return 0;\n}\n`;
  eslintPair(fn(37), fn(38), "max-lines-per-function", 1);
  eslintPair(cx(7), cx(8), "complexity", 1);
  eslintPair(dp(3), dp(4), "max-depth", 2);
  H.withTempDir(H.copyBase({ [`${API}/bad.ts`]: "export function broken( {\n" }), (d) => {
    let rejected = false;
    try {
      H.assertEslint(H.runBin("eslint", [`${API}/bad.ts`, "--format", "json"], d), `${API}/bad.ts`, "complexity", 1);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error("Parse error must not match rule");
  });
  return 4;
}
function runKnipFixtures(): number {
  const kp = H.copyBase({
    "gates/run.ts": "export {};\n",
    "tests/run-fixtures.ts": "export {};\n",
    [`${API}/index.ts`]: 'import { u } from "./lib.ts";\nexport const Plugin = u;\n',
    [`${API}/lib.ts`]: "export const u = 1;\n",
    "apps/madarch/src/main.ts": `import { Plugin } from "../../../${API}/index.ts";\nconsole.log(Plugin);\n`,
  });
  const kArgs = ["--include-entry-exports", "--reporter", "json"];
  const pass = (d: string): void => {
    const r = H.runBin("knip", kArgs, d);
    if (r.status !== 0) throw new Error(`knip pass: ${r.stdout}${r.stderr}`);
  };
  H.withTempDir(kp, pass);
  H.withTempDir({ ...kp, [`${API}/lib.ts`]: "export const u = 1;\nexport const dead = 2;\n" }, (d) =>
    H.assertKnip(H.runBin("knip", kArgs, d), `${API}/lib.ts`, "dead"),
  );
  const tFile = `import { tOnly } from "../${API}/lib.ts";\nconsole.log(tOnly);\n`;
  H.withTempDir(
    { ...kp, [`${API}/lib.ts`]: "export const u = 1;\nexport const tOnly = 2;\n", "tests/t.test.ts": tFile },
    (d) => {
      pass(d);
      H.assertKnip(H.runBin("knip", ["--production", "--strict", ...kArgs], d), `${API}/lib.ts`, "tOnly");
    },
  );
  return 2;
}
export const runG5AndG6Fixtures = (): number =>
  runG5Pairs() + runG6SizeAndDepPairs() + runG6GitDiffPairs() + runEslintFixtures() + runKnipFixtures();
