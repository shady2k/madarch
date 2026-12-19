import fs from "node:fs";
import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactDom from "react-dom";
import * as ReactDomClient from "react-dom/client";
import { PLATFORM_IMPORT_MAP, PLATFORM_MODULES, PLATFORM_RUNTIME_PATH, type PlatformModule } from "./platform.ts";

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED = new Set(["default", "__esModule", "class", "function", "return", "var", "let", "const", "export"]);
const transpiler = new Bun.Transpiler({ loader: "ts" });

const STATIC_NPM: Partial<Record<PlatformModule, unknown>> = {
  react: React,
  "react/jsx-runtime": ReactJsxRuntime,
  "react-dom": ReactDom,
  "react-dom/client": ReactDomClient,
};

function scanTsExports(specifier: string): string[] {
  const file = Bun.resolveSync(specifier, import.meta.dirname);
  const { exports } = transpiler.scan(fs.readFileSync(file, "utf8"));
  return exports.filter((key) => IDENT_RE.test(key) && !RESERVED.has(key)).sort();
}

function collectObjectKeys(mod: unknown): string[] {
  const keys = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    for (const key of Object.keys(value)) {
      if (IDENT_RE.test(key) && !RESERVED.has(key)) keys.add(key);
    }
  };
  add(mod);
  if (typeof mod === "object" && mod !== null && "default" in mod) {
    add((mod as { readonly default?: unknown }).default);
  }
  return [...keys].sort();
}

function exportKeysFor(specifier: PlatformModule): string[] {
  const mod = STATIC_NPM[specifier];
  return mod !== undefined ? collectObjectKeys(mod) : scanTsExports(specifier);
}

function buildShim(specifier: PlatformModule): Blob {
  const keys = exportKeysFor(specifier);
  const lines = [
    `import { __modules } from ${JSON.stringify(PLATFORM_RUNTIME_PATH)};`,
    `const raw = __modules[${JSON.stringify(specifier)}];`,
    `const def = raw && typeof raw === "object" && "default" in raw ? raw.default : raw;`,
    `const pick = (k) => (raw && typeof raw === "object" && k in raw ? raw[k] : def && typeof def === "object" ? def[k] : undefined);`,
    `export default def;`,
    ...keys.map((key) => `export const ${key} = pick(${JSON.stringify(key)});`),
  ];
  return new Blob([`${lines.join("\n")}\n`], { type: "text/javascript; charset=utf-8" });
}

export async function buildPlatformAssets(): Promise<ReadonlyMap<string, Blob>> {
  const entry = new URL("./platform-runtime.ts", import.meta.url).pathname;
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    minify: true,
    throw: true,
  });
  const runtime = outputs[0];
  if (!runtime) throw new Error("Platform runtime bundle is missing");
  const files = new Map<string, Blob>([[PLATFORM_RUNTIME_PATH, runtime]]);
  for (const specifier of PLATFORM_MODULES) {
    files.set(PLATFORM_IMPORT_MAP[specifier], buildShim(specifier));
  }
  return files;
}
