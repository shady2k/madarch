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
