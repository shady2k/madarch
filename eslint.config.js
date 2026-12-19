import fs from "node:fs";
import path from "node:path";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const lim = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "gates/limits.json"), "utf8"));
const ml = (max) => ["error", { max, skipBlankLines: false, skipComments: false }];
const shared = {
  "max-lines": ml(lim.fileMaxLines),
  "max-lines-per-function": [
    "error",
    { max: lim.functionMaxLines, skipBlankLines: false, skipComments: false, IIFEs: true },
  ],
  complexity: ["error", { max: lim.maxComplexity, variant: "classic" }],
  "max-depth": ["error", lim.maxDepth],
};
const tsRules =
  "no-explicit-any,no-unsafe-assignment,no-unsafe-call,no-unsafe-argument,no-unsafe-member-access,no-unsafe-return,no-floating-promises,no-misused-promises,no-non-null-assertion,no-unused-vars".split(
    ",",
  );
const strictTs = {
  ...Object.fromEntries(tsRules.map((r) => [`@typescript-eslint/${r}`, "error"])),
  "@typescript-eslint/ban-ts-comment": [
    "error",
    { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true, "ts-check": true },
  ],
};
export default [
  { ignores: ["node_modules/**", "vendor/**"] },
  {
    files: ["**/*.{js,jsx,cjs,mjs,ts,tsx,mts,cts}"],
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    ...js.configs.recommended,
    rules: { ...js.configs.recommended.rules, ...shared },
  },
  { files: ["**/*.jsx"], languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } } },
  { files: ["**/*.cjs"], languageOptions: { sourceType: "commonjs", globals: { module: "readonly" } } },
  ...tseslint.configs.strictTypeChecked.map((c) => ({ ...c, files: ["**/*.{ts,tsx,mts,cts}"] })),
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: { ...shared, ...strictTs },
  },
  {
    files: ["tests/**/*.{ts,tsx,mts,cts}", "**/*.test.{ts,tsx,mts,cts}"],
    rules: { "max-lines": ml(lim.testFileMaxLines) },
  },
];
