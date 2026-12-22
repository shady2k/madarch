import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cruise, type IConfiguration, type IFlattenedRuleSet } from "dependency-cruiser";
import { ESLint } from "eslint";
import * as H from "./harness.ts";

export type BinResult = { status: number; stdout: string; stderr: string };
export type LintFn = (rel: string, code: string) => Promise<BinResult>;

const ROOT = process.cwd();
let cachedDcConfig: Promise<IConfiguration> | undefined;

async function loadDepcruiseConfig(): Promise<IConfiguration> {
  if (cachedDcConfig === undefined) {
    const url = pathToFileURL(path.join(ROOT, ".dependency-cruiser.cjs")).href;
    cachedDcConfig = import(url).then((mod: unknown) => {
      const cfg = (mod as { default?: IConfiguration }).default;
      if (cfg === undefined) throw new Error("Failed to load .dependency-cruiser.cjs");
      return cfg;
    });
  }
  return cachedDcConfig;
}

export async function runDepcruise(target: string, cwd: string): Promise<BinResult> {
  const cfg = await loadDepcruiseConfig();
  const prev = process.cwd();
  process.chdir(cwd);
  try {
    const res = await cruise([target], {
      ...cfg.options,
      validate: true,
      ruleSet: { forbidden: cfg.forbidden } as IFlattenedRuleSet,
      outputType: "json",
    });
    if (typeof res.output !== "string") throw new Error("depcruise did not return JSON string output");
    return { status: 0, stdout: res.output, stderr: "" };
  } finally {
    process.chdir(prev);
  }
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

export async function withAsyncTempDir<T>(files: Record<string, string>, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fix-"));
  try {
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
    writeFiles(dir, files);
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function runAsyncPair(pass: () => Promise<unknown>, fail: () => Promise<unknown>): Promise<number> {
  await pass();
  await fail();
  return 1;
}

export async function withSharedEslint<T>(run: (lint: LintFn) => Promise<T>): Promise<T> {
  // CI=true enables @typescript-eslint singleRun, switching reused paths to
  // createIsolatedProgram without tsconfig strictNullChecks.
  const prevSingleRun = process.env.TSESTREE_SINGLE_RUN;
  process.env.TSESTREE_SINGLE_RUN = "false";
  try {
    return await withAsyncTempDir(H.copyBase({}), async (dir) => {
      const eslint = new ESLint({ cwd: dir });
      const lint: LintFn = async (rel, code) => {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, code, "utf8");
        try {
          const results = await eslint.lintFiles([rel]);
          const failed = results.some((r) => r.errorCount > 0 || r.fatalErrorCount > 0 || r.warningCount > 0);
          return { status: failed ? 1 : 0, stdout: JSON.stringify(results), stderr: "" };
        } finally {
          fs.writeFileSync(full, "export {};\n", "utf8");
          await eslint.lintFiles([rel]);
        }
      };
      return run(lint);
    });
  } finally {
    if (prevSingleRun === undefined) delete process.env.TSESTREE_SINGLE_RUN;
    else process.env.TSESTREE_SINGLE_RUN = prevSingleRun;
  }
}
