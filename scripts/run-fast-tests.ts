#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

export const CLI_SMOKE_FILES = new Set(["tests/cli.test.ts", "tests/app-memory-graph.test.ts"]);

export function listFastTestFiles(): string[] {
  return readdirSync("tests")
    .filter((name) => name.endsWith(".test.ts") || name.endsWith(".test.tsx"))
    .map((name) => `tests/${name}`)
    .filter((path) => !CLI_SMOKE_FILES.has(path))
    .sort();
}

if (import.meta.main) {
  const files = listFastTestFiles();
  const res = spawnSync("bun", ["test", ...files], { stdio: "inherit" });
  process.exit(res.status ?? 1);
}
