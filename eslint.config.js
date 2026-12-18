import js from "@eslint/js";
import tseslint from "typescript-eslint";

const shared = {
  "max-lines": ["error", { max: 180, skipBlankLines: false, skipComments: false }],
  "max-lines-per-function": ["error", { max: 40, skipBlankLines: false, skipComments: false, IIFEs: true }],
  complexity: ["error", { max: 8, variant: "classic" }],
  "max-depth": ["error", 3],
};

const tsErr = [
  "no-explicit-any",
  "no-unsafe-assignment",
  "no-unsafe-call",
  "no-unsafe-argument",
  "no-unsafe-member-access",
  "no-unsafe-return",
  "no-floating-promises",
  "no-misused-promises",
  "no-non-null-assertion",
  "no-unused-vars",
];
const strictTs = {
  ...Object.fromEntries(tsErr.map((r) => [`@typescript-eslint/${r}`, "error"])),
  "@typescript-eslint/ban-ts-comment": [
    "error",
    { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true, "ts-check": true },
  ],
};

export default [
  { ignores: ["node_modules/**"] },
  {
    files: ["**/*.{js,cjs,mjs,ts}"],
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    ...js.configs.recommended,
    rules: { ...js.configs.recommended.rules, ...shared },
  },
  { files: ["**/*.cjs"], languageOptions: { sourceType: "commonjs", globals: { module: "readonly" } } },
  ...tseslint.configs.strictTypeChecked.map((c) => ({ ...c, files: ["**/*.ts"] })),
  {
    files: ["**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: { ...shared, ...strictTs },
  },
  {
    files: ["tests/**/*.ts", "**/*.test.ts"],
    rules: { "max-lines": ["error", { max: 240, skipBlankLines: false, skipComments: false }] },
  },
];
