import { checkExtractorGlobals } from "../gates/io-boundary.ts";
import { test } from "node:test";
import { runG1G2 } from "../gates/g1-g2.ts";
import { assertRule, withTempDir } from "./harness.ts";

const pathFor = (name: string) => `plugins/fill/markdown/src/${name}.ts`;
const allowed = pathFor("normalize");
const denied: Record<string, readonly [source: string, rule: string]> = {
  dynamic: ["import('node:fs')", "G1/no-dynamic-import"],
  loader: ["const load = require; load('node:fs');", "G1/no-dynamic-import"],
  importEquals: ["import fs = require('node:fs'); void fs;", "G1/no-dynamic-import"],
  reexport: ["export { readFile } from 'node:fs';", "G1/external-dep"],
  network: ["export const read = fetch;", "io-boundary/ambient"],
  env: ["const { env } = process;", "io-boundary/ambient"],
  ambientNetwork: ["const sender = navigator;", "io-boundary/global"],
  filesystem: ["const { file } = Bun;", "io-boundary/ambient"],
};

void test("deterministic extractor I/O checks", { timeout: 60_000 }, () => {
  const files = Object.fromEntries(Object.entries(denied).map(([name, [source]]) => [pathFor(name), source]));
  files[allowed] = "export const normalize = (text: string) => text.trim();";
  withTempDir(files, (directory) => {
    const violations = runG1G2(directory);
    for (const [name, [source, rule]] of Object.entries(denied)) assertRule(violations, rule, pathFor(name), 1, source);
    if (violations.some((violation) => violation.file === allowed)) throw new Error("Data-only extractor rejected");
  });
});

void test("I/O coverage rejects empty and incomplete extractor inventories", () => {
  const expected = ["repo", "markdown", "db-schema"].map((name) => `plugins/fill/${name}/src/index.ts`);
  const files = Object.fromEntries(expected.map((file) => [file, "export {};"]));
  withTempDir(files, (directory) => {
    for (const file of expected)
      assertRule(checkExtractorGlobals(directory, [], {}), "io-boundary/coverage", file, 1, "empty inventory");
    assertRule(
      checkExtractorGlobals(directory, expected.slice(1), {}),
      "io-boundary/coverage",
      expected[0] ?? "",
      1,
      "partial inventory",
    );
  });
});

void test("schema helpers do not open type-only packages to other runtime SDK imports", () => {
  const object = "packages/contracts/object/src/view.ts";
  const validator = "plugins/platform/contract-validator/src/json-data.ts";
  const fixtures = [
    [object, 'import { jsonValueRef as ref, type ServiceToken } from "@madarch/plugin-api";', true],
    [object, 'import { jsonValueRef, requireMethods as ref } from "@madarch/plugin-api";', false],
    [object, 'import * as api from "@madarch/plugin-api";', false],
    [object, 'export { jsonValueRef } from "@madarch/plugin-api";', false],
    [validator, 'import { MAX_JSON_DEPTH } from "@madarch/plugin-api";', true],
    [validator, 'import { requireMethods } from "@madarch/plugin-api";', false],
    ["packages/contracts/object/src/other.ts", 'import { jsonValueRef } from "@madarch/plugin-api";', false],
  ] as const;
  const entry = "packages/plugin-api/src/index.ts";
  const config = JSON.stringify({
    compilerOptions: { moduleResolution: "Bundler", paths: { "@madarch/plugin-api": [`./${entry}`] } },
  });
  for (const [file, source, allowed] of fixtures) {
    withTempDir({ [file]: source, [entry]: "export {};", "tsconfig.json": config }, (root) => {
      const violations = runG1G2(root);
      if (allowed && violations.some((v) => v.file === file))
        throw new Error(`Schema import denied: ${source}: ${JSON.stringify(violations)}`);
      if (!allowed) assertRule(violations, "G1/contracts-type-only", file, 1, source);
    });
  }
});
