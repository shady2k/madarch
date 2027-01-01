#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { parseArgs as nodeParseArgs } from "node:util";

export interface ScopedCheck {
  readonly id: "test:pg" | "check:doop-screen" | "check:cli-smoke";
  readonly command: readonly string[];
  readonly matches: (file: string) => boolean;
}

const matchesPrefix = (file: string, prefixes: readonly string[]): boolean =>
  prefixes.some((prefix) => file === prefix || file.startsWith(prefix));

export const SCOPED_CHECKS: readonly ScopedCheck[] = [
  {
    id: "test:pg",
    command: ["bun", "run", "test:pg"],
    matches: (file) => matchesPrefix(file, ["plugins/storage/postgres/"]),
  },
  {
    id: "check:doop-screen",
    command: ["bun", "run", "check:doop-screen"],
    matches: (file) => matchesPrefix(file, ["plugins/page/", "plugins/ui/"]),
  },
  {
    id: "check:cli-smoke",
    command: ["bun", "run", "check:cli-smoke"],
    matches: (file) => matchesPrefix(file, ["packages/cli/", "apps/madarch/"]),
  },
];

export function selectScopedChecks(files: readonly string[], only?: readonly string[]): ScopedCheck[] {
  const normalized = files.map((file) => file.replace(/\\/g, "/").replace(/^\.\//, ""));
  const allowed = only?.length ? new Set(only) : undefined;
  return SCOPED_CHECKS.filter(
    (check) => (!allowed || allowed.has(check.id)) && normalized.some((file) => check.matches(file)),
  );
}

function changedFilesFromGit(base: string): string[] {
  const diff = spawnSync("git", ["diff", "--name-only", `${base}...HEAD`], { encoding: "utf8" });
  if (diff.status !== 0) {
    throw new Error(`git diff failed for base "${base}": ${diff.stderr.trim()}`);
  }
  return diff.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

const parseFilesList = (raw: string): string[] =>
  raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

function parseArgs(argv: readonly string[]) {
  const { values } = nodeParseArgs({
    args: [...argv],
    options: {
      "dry-run": { type: "boolean", default: false },
      base: { type: "string" },
      files: { type: "string" },
      only: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log("Usage: bun scripts/check-scoped.ts [--base <ref>] [--files <a,b>] [--only <id,...>] [--dry-run]");
    process.exit(0);
  }
  return {
    dryRun: values["dry-run"],
    base: values.base ?? (process.env.MADARCH_BASE_SHA?.trim() || "origin/main"),
    files: values.files === undefined ? undefined : parseFilesList(values.files),
    only: values.only === undefined ? undefined : parseFilesList(values.only),
  };
}

if (import.meta.main) {
  const { dryRun, base, files, only } = parseArgs(process.argv.slice(2));
  const changed = files ?? changedFilesFromGit(base);
  const selected = selectScopedChecks(changed, only);
  if (!selected.length) {
    console.log("No heavy scoped checks triggered.");
    process.exit(0);
  }
  for (const check of selected) {
    console.log(`${dryRun ? "[dry-run] " : ""}running ${check.id}: ${check.command.join(" ")}`);
    if (dryRun) continue;
    const res = spawnSync(check.command[0] ?? "bun", check.command.slice(1), { stdio: "inherit" });
    if (res.status !== 0) process.exit(res.status ?? 1);
  }
}
