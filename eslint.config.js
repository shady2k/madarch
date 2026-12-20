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
    files: ["plugins/{fill,platform/fill}/**/*.{js,jsx,cjs,mjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@madarch/contract-graph", "@madarch/contract-graph/**", "**/packages/contracts/graph/**"],
              message: "Use operations.v1 from fill.",
            },
            {
              group: ["@madarch/entity-runtime", "@madarch/entity-runtime/**", "**/packages/entity-runtime/**"],
              message: "Use the public entity plugin contract from fill.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ObjectExpression > Property:matches([key.name='kind'], [key.value='kind']):matches([value.value='node'], [value.value='edge'])",
          message: "Submit an entity operation instead of a raw graph fact.",
        },
      ],
    },
  },
  {
    files: ["{plugins,packages/kernel}/**/*.{js,jsx,cjs,mjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-globals": [
        "error",
        { globals: [{ name: "console", message: "Use ctx.log or ctx.withSpan." }], checkGlobalObject: true },
      ],
      "no-restricted-properties": [
        "error",
        ...["process", "Bun"].flatMap((object) =>
          ["stdout", "stderr"].map((property) => ({
            object,
            property,
            message: "Use ctx.log or ctx.withSpan.",
          })),
        ),
      ],
    },
  },
  {
    files: ["tests/**/*.{ts,tsx,mts,cts}", "**/*.test.{ts,tsx,mts,cts}"],
    rules: { "max-lines": ml(lim.testFileMaxLines) },
  },
];
