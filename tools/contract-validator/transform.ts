import { errorReturn } from "./errors.ts";
import { normalizeFlow } from "./control-flow.ts";

const EXPORT_ALIAS = /^export const (\w+) = (validate\d+);$/;
const RUNTIME_REQUIRE = /^const (func\d+) = require\("([^"]+)"\)\.default;$/;
const OWN_HELPER = /^const (func\d+) = Object\.prototype\.hasOwnProperty;$/;
const SCHEMA_CONST = /^const schema\d+ = .*;$/;
const FUNCTION_HEADER = /^function (validate\d+)\(/;
const FUNCTION_SUFFIX = "={}){";
const RUNTIME_IMPORTS: Readonly<Record<string, { importName: string; statement: string }>> = {
  "ajv/dist/runtime/ucs2length": {
    importName: "ucs2length",
    statement: 'import ucs2length from "ajv/dist/runtime/ucs2length";',
  },
};

interface StandaloneState {
  readonly validatorNames: Map<string, string>;
  readonly runtimeNames: Map<string, string>;
  readonly runtimeImports: Set<string>;
  readonly ownHelpers: Set<string>;
}

const runName = (exportName: string): string => `run${exportName[0]?.toUpperCase() ?? ""}${exportName.slice(1)}`;

function recordAlias(line: string, names: Map<string, string>): void {
  const alias = EXPORT_ALIAS.exec(line);
  if (!alias) return;
  const exportName = alias[1];
  const validatorId = alias[2];
  if (!exportName || !validatorId) throw new Error(`Malformed generated export: ${line}`);
  names.set(validatorId, runName(exportName));
}

function recordRuntime(line: string, state: StandaloneState): void {
  const runtime = RUNTIME_REQUIRE.exec(line);
  if (!runtime) return;
  const funcName = runtime[1];
  const moduleName = runtime[2];
  if (!funcName || !moduleName) throw new Error(`Malformed generated runtime import: ${line}`);
  const mapping = RUNTIME_IMPORTS[moduleName];
  if (!mapping) throw new Error(`Unsupported generated runtime dependency: ${moduleName}`);
  state.runtimeNames.set(funcName, mapping.importName);
  state.runtimeImports.add(mapping.statement);
}

function scanModifiers(rawLines: readonly string[]): StandaloneState {
  const state: StandaloneState = {
    validatorNames: new Map(),
    runtimeNames: new Map(),
    runtimeImports: new Set(),
    ownHelpers: new Set(),
  };
  for (const line of rawLines) {
    const helper = OWN_HELPER.exec(line)?.[1];
    if (helper !== undefined) state.ownHelpers.add(helper);
    recordAlias(line, state.validatorNames);
    recordRuntime(line, state);
  }
  return state;
}

function functionHeader(line: string, state: StandaloneState): string | undefined {
  const match = FUNCTION_HEADER.exec(line);
  const validatorId = match?.[1];
  if (!validatorId) return undefined;
  const name = state.validatorNames.get(validatorId);
  if (!name) throw new Error(`Generated validator has no export alias: ${validatorId}`);
  if (!line.startsWith(`function ${validatorId}(data, {instancePath="", `) || !line.endsWith(FUNCTION_SUFFIX)) {
    throw new Error(`Unsupported generated validator header: ${line}`);
  }
  return `function ${name}(data: unknown, instancePath = ""): readonly ValidationIssue[] | null {`;
}

function applyNames(line: string, state: StandaloneState): string {
  let result = line;
  for (const [validatorId, name] of state.validatorNames) result = result.replaceAll(validatorId, name);
  for (const [funcName, name] of state.runtimeNames) result = result.replaceAll(`${funcName}(`, `${name}(`);
  for (const helper of state.ownHelpers) result = result.replaceAll(`${helper}.call(`, "Object.hasOwn(");
  return result;
}

const SKIP_LINES = [
  /^$/,
  /^"use strict";$/,
  RUNTIME_REQUIRE,
  OWN_HELPER,
  SCHEMA_CONST,
  /^let (?:vErrors|errors)\b/,
  /^const _errs\d+ = errors;$/,
  /^validate\d+\.errors = vErrors;$/,
];

function skipLine(line: string): boolean {
  if (/^const schema\d+ = /.test(line) && !SCHEMA_CONST.test(line)) {
    throw new Error(`Unsupported multiline generated schema: ${line}`);
  }
  return SKIP_LINES.some((pattern) => pattern.test(line));
}

function aliasLine(line: string, state: StandaloneState): string | undefined {
  const alias = EXPORT_ALIAS.exec(line);
  if (!alias) return undefined;
  const exportName = alias[1];
  const validatorId = alias[2];
  if (!exportName || !validatorId) throw new Error(`Malformed generated export: ${line}`);
  const name = state.validatorNames.get(validatorId);
  if (!name) throw new Error(`Generated validator has no export alias: ${validatorId}`);
  return `export const ${exportName} = makeCompiled(${name});`;
}

function errorBranch(rawLines: readonly string[], index: number): { line: string; nextIndex: number } | undefined {
  const errorLine = errorReturn(rawLines[index] ?? "");
  if (errorLine === undefined) return undefined;
  let nextIndex = index;
  if (rawLines[nextIndex + 1] === "return false;") nextIndex++;
  if (rawLines[nextIndex + 1] === "break;") nextIndex++;
  return { line: errorLine, nextIndex };
}

function normalizeLine(
  rawLines: readonly string[],
  index: number,
  state: StandaloneState,
): { line?: string; nextIndex: number } {
  const line = rawLines[index] ?? "";
  if (skipLine(line)) return { nextIndex: index };
  const alias = aliasLine(line, state);
  if (alias !== undefined) return { line: alias, nextIndex: index };
  const header = functionHeader(line, state);
  if (header) return { line: header, nextIndex: index };
  const error = errorBranch(rawLines, index);
  if (error) return error;
  if (/\.errors = /.test(line)) throw new Error(`Unsupported generated error assignment: ${line}`);
  return { line, nextIndex: index };
}

function bodyLines(rawLines: readonly string[], state: StandaloneState): string[] {
  const body: string[] = [];
  for (let index = 0; index < rawLines.length; index++) {
    const normalized = normalizeLine(rawLines, index, state);
    index = normalized.nextIndex;
    if (normalized.line !== undefined) body.push(applyNames(normalized.line, state));
  }
  return normalizeFlow(body);
}

function assertClean(lines: readonly string[]): void {
  for (const line of lines) {
    if (/validate\d+|schema\d+|func\d+|parentData|rootData|_errs|vErrors|\berrors\b|\bbreak;|require\(/.test(line)) {
      throw new Error(`Untransformed generated validator construct: ${line}`);
    }
    if (/(?<![\w.])is(?:NaN|Finite)\(/.test(line)) throw new Error(`Unstrict numeric helper: ${line}`);
  }
}

function profileImport(body: readonly string[]): string {
  const names = [
    "failAdditional",
    "failMaximum",
    "failMinimum",
    "failMinLength",
    "failType",
    "isRecord",
    "makeCompiled",
  ];
  const used = names.filter((name) => body.some((line) => line.includes(`${name}(`)));
  return `import { ${used.join(", ")}, type ValidationIssue } from "./profile.ts";`;
}

export function transformStandalone(raw: string): string {
  const rawLines = raw.split("\n");
  const state = scanModifiers(rawLines);
  const body = bodyLines(rawLines, state);
  assertClean(body);
  const imports = [...state.runtimeImports, profileImport(body)];
  return `${imports.join("\n")}\n\n${body.join("\n")}\n`;
}
