import { runG6 } from "../gates/g6.ts";
import * as H from "./harness.ts";

const ml = (n: number): string =>
  Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join("\n") + "\n";
const jsx = (n: number): string => `export const V = () => <Box />;\n${n > 1 ? ml(n - 1) : ""}`;
const [API, K, PA] = ["packages/plugin-api/src", "packages/kernel/src", "plugins/data/a/src"];
const PKG = "packages/plugin-api/package.json";
type KernelLimits = { kernelMaxLines: number; kernelFileLimits: Array<[string, number]> };
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function requireField(obj: Record<string, unknown>, field: string): unknown {
  if (!Object.hasOwn(obj, field)) throw new Error(`gates/limits.json is missing required field ${field}`);
  return obj[field];
}
function parsePositiveInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`gates/limits.json field ${field} must be a positive safe integer`);
  }
  return value;
}
function parseKernelLimits(raw: string): KernelLimits {
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) throw new Error("gates/limits.json must be a plain object");
  const kernelMaxLines = parsePositiveInt(requireField(parsed, "kernelMaxLines"), "kernelMaxLines");
  const rawFileLimits = requireField(parsed, "kernelFileLimits");
  if (!isPlainObject(rawFileLimits)) throw new Error("gates/limits.json field kernelFileLimits must be a plain object");
  const kernelFileLimits = Object.entries(rawFileLimits).map<[string, number]>(([name, limit]) => [
    name,
    parsePositiveInt(limit, `kernelFileLimits.${name}`),
  ]);
  return { kernelMaxLines, kernelFileLimits };
}
function buildKernelTotalCase(): [Record<string, string>, Record<string, string>] {
  const raw = H.copyBase({})["gates/limits.json"];
  if (raw === undefined) throw new Error("Missing gates/limits.json in fixture base");
  const { kernelMaxLines, kernelFileLimits } = parseKernelLimits(raw);
  const pass: Record<string, string> = {};
  let remaining = kernelMaxLines;
  let bump: [string, number] | undefined;
  for (const [name, max] of kernelFileLimits) {
    const size = Math.min(max, remaining);
    if (size > 0) pass[`${K}/${name}`] = ml(size);
    if (size < max) bump = [name, size];
    remaining -= size;
  }
  if (remaining > 0 || bump === undefined) {
    throw new Error("gates/limits.json kernelFileLimits must exceed kernelMaxLines");
  }
  return [pass, { ...pass, [`${K}/${bump[0]}`]: ml(bump[1] + 1) }];
}

function runG6SizeAndDepPairs(): number {
  const [kernelOk, kernelOver] = buildKernelTotalCase();
  const api = (b: number) => ({ [`${API}/a.ts`]: ml(180), [`${API}/b.ts`]: ml(b) });
  const dBad = '{"devDependencies":{"lodash":"4.17.21"}}\n';
  const rows: Array<[Record<string, string>, Record<string, string>, string, string, number, boolean?]> = [
    [{ [`${API}/ok.ts`]: ml(180) }, { [`${API}/big.mts`]: ml(181) }, "G6/file-lines", `${API}/big.mts`, 181, true],
    [{ [`${PA}/ok.tsx`]: jsx(180) }, { [`${PA}/big.tsx`]: jsx(181) }, "G6/file-lines", `${PA}/big.tsx`, 181, true],
    [{ [`${PA}/ok.tsx`]: jsx(1) }, { [`${PA}/bad.jsx`]: jsx(1) }, "G6/unsupported-format", `${PA}/bad.jsx`, 1],
    [
      { "tests/ok.test.ts": ml(240) },
      { "tests/big.test.ts": ml(241) },
      "G6/test-file-lines",
      "tests/big.test.ts",
      241,
      true,
    ],
    [{ [`${K}/health.ts`]: ml(50) }, { [`${K}/health.ts`]: ml(51) }, "G6/kernel-file-lines", `${K}/health.ts`, 51],
    [kernelOk, kernelOver, "G6/kernel-total-lines", "packages/kernel", 1],
    [api(70), api(71), "G6/plugin-api-total-lines", "packages/plugin-api", 1],
    [{ [PKG]: '{"dependencies":{}}\n' }, { [PKG]: dBad }, "G6/dep-whitelist", PKG, 1],
  ];
  let pairs = 0;
  for (const [pf, ff, r, f, l, warn] of rows) {
    pairs += H.runPair(
      () => H.withTempDir(H.copyBase(pf), (d) => H.assertPass(runG6(d, null), `${r} pass`)),
      () =>
        H.withTempDir(H.copyBase(ff), (d) =>
          warn
            ? H.assertWarn(runG6(d, null), r, f, l, `${r} warn`)
            : H.assertRule(runG6(d, null), r, f, l, `${r} fail`),
        ),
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
        H.assertWarn(nf(runG6(d, null)), "G6/file-lines", `${PA}/big.jsx`, 181, "jsx 181"),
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
function runLocaleFormatPair(): number {
  const locale = "plugins/data/a/locales/";
  const valid = '{"greeting":"Hello"}';
  const invalid = {
    [`${locale}en.json`]: '{"greeting":1}',
    [`${locale}ru.json`]: "{",
    [`${locale}fr_CA.json`]: valid,
    [`${locale}nested/de.json`]: valid,
    [`${PA}/en.json`]: valid,
  };
  return H.runPair(
    () =>
      H.withTempDir(H.copyBase({ [`${locale}en.json`]: valid, [`${locale}fr-CA.json`]: valid }), (dir) =>
        H.assertPass(runG6(dir, null), "plugin dictionaries"),
      ),
    () =>
      H.withTempDir(H.copyBase(invalid), (dir) => {
        const violations = runG6(dir, null);
        for (const file of Object.keys(invalid))
          H.assertRule(violations, "G6/unsupported-format", file, 1, "invalid locale file");
      }),
  );
}
export function runG6SizeFixtures(): number {
  return runLocaleFormatPair() + runG6SizeAndDepPairs() + runG6GitDiffPairs() + runG6JsxBudgetPairs();
}
