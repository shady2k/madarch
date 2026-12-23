import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import prettier from "prettier";
import { compileStandalone } from "../../plugins/platform/contract-validator/tools/compile.ts";
import { transformStandalone } from "./transform.ts";

export async function renderGeneratedSource(): Promise<string> {
  const source = transformStandalone(compileStandalone());
  return await prettier.format(source, { parser: "typescript", printWidth: 120 });
}

const GENERATED_FILE = resolve(import.meta.dirname, "../../plugins/platform/contract-validator/src/generated.ts");

async function checkFreshness(): Promise<void> {
  const expected = await renderGeneratedSource();
  const current = await readFile(GENERATED_FILE, "utf8");
  if (current !== expected) {
    throw new Error("contract-validator generated.ts is stale; run bun tools/contract-validator/build.ts");
  }
}

async function main(): Promise<void> {
  if (process.argv.includes("--check")) {
    await checkFreshness();
    return;
  }
  await writeFile(GENERATED_FILE, await renderGeneratedSource());
}

if (import.meta.main) await main();
