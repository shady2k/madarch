import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";

const ENGINE_FILE = "plugins/renderer/archify/src/engine.ts";
const ARCHIFY_PREFIX = "plugins/renderer/archify/";
const GATE_SELF = "gates/archify-normalize.ts";
const NORMALIZER_SPEC = "./normalize.ts";
const NORMALIZER_FN = "normalizeArchifyDocument";
const VENDOR_ARCH_SCRIPT = "render-architecture.mjs";

function parseFile(root: string, rel: string): ts.SourceFile | undefined {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return undefined;
  return ts.createSourceFile(rel, fs.readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true);
}

function isNormalizerImport(node: ts.Node): boolean {
  if (!ts.isImportDeclaration(node) || !ts.isStringLiteralLike(node.moduleSpecifier)) return false;
  if (node.moduleSpecifier.text !== NORMALIZER_SPEC) return false;
  const bindings = node.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return false;
  return bindings.elements.some((el) => (el.propertyName ?? el.name).text === NORMALIZER_FN);
}

function isNormalizerCall(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === NORMALIZER_FN;
}

function checkEngineCallsNormalizer(root: string, errors: S.Violation[]): void {
  const sf = parseFile(root, ENGINE_FILE);
  if (!sf) {
    S.add(errors, "G1/archify-normalize", ENGINE_FILE, 1, "Missing Archify engine file");
    return;
  }
  const state = { imported: false, called: false };
  const visit = (node: ts.Node): void => {
    if (isNormalizerImport(node)) state.imported = true;
    if (isNormalizerCall(node)) state.called = true;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!state.imported) {
    S.add(errors, "G1/archify-normalize", ENGINE_FILE, 1, `Must import ${NORMALIZER_FN} from ${NORMALIZER_SPEC}`);
  }
  if (!state.called) {
    S.add(errors, "G1/archify-normalize", ENGINE_FILE, 1, `Must call ${NORMALIZER_FN}() before invoking Archify`);
  }
}

function checkNoDirectVendorBypass(root: string, files: readonly string[], errors: S.Violation[]): void {
  for (const rel of files) {
    const posix = rel.split(path.sep).join("/");
    if (posix.startsWith(ARCHIFY_PREFIX) || posix === GATE_SELF || posix.startsWith("tests/")) continue;
    const text = fs.readFileSync(path.join(root, rel), "utf8");
    if (!text.includes(VENDOR_ARCH_SCRIPT)) continue;
    const line = text.split(/\r?\n/).findIndex((row) => row.includes(VENDOR_ARCH_SCRIPT)) + 1;
    S.add(
      errors,
      "G1/archify-normalize",
      posix,
      line || 1,
      `Direct reference to ${VENDOR_ARCH_SCRIPT} bypasses ${NORMALIZER_FN}`,
    );
  }
}

export function checkArchifyNormalize(root: string, files: readonly string[]): S.Violation[] {
  const errors: S.Violation[] = [];
  checkEngineCallsNormalizer(root, errors);
  checkNoDirectVendorBypass(root, files, errors);
  return errors;
}

if (import.meta.main) {
  const root = process.cwd();
  const violations = checkArchifyNormalize(root, S.walkFiles(root, S.TS_EXTS));
  for (const v of violations) {
    console.error(`${v.rule} ${v.file}:${String(v.line)} ${v.message}`);
  }
  if (violations.length > 0) process.exit(1);
}
