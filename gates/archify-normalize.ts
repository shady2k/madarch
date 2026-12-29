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
const DOCUMENT_JSON = "document.json";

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

function isNormalizerCall(node: ts.Node | undefined): boolean {
  return Boolean(
    node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === NORMALIZER_FN,
  );
}

function isDocumentJsonExpr(node: ts.Node | undefined): boolean {
  if (!node) return false;
  if (ts.isStringLiteralLike(node)) return path.posix.basename(node.text) === DOCUMENT_JSON;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "join") {
    const last = node.arguments.at(-1);
    return Boolean(last && ts.isStringLiteralLike(last) && last.text === DOCUMENT_JSON);
  }
  return false;
}

function isWriteFileSyncCall(node: ts.CallExpression): boolean {
  if (ts.isIdentifier(node.expression)) return node.expression.text === "writeFileSync";
  return ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "writeFileSync";
}

function isJsonStringifyCall(node: ts.Node | undefined): ts.CallExpression | undefined {
  if (!node || !ts.isCallExpression(node)) return undefined;
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "JSON" &&
    node.expression.name.text === "stringify"
  ) {
    return node;
  }
  return undefined;
}

function unwrapNormalizedArg(arg: ts.Expression | undefined, normalizedVars: ReadonlySet<string>): boolean {
  if (!arg) return false;
  if (isNormalizerCall(arg)) return true;
  return ts.isIdentifier(arg) && normalizedVars.has(arg.text);
}

function collectBindings(sf: ts.SourceFile): {
  imported: boolean;
  documentPathVars: Set<string>;
  normalizedVars: Set<string>;
} {
  const state = {
    imported: false,
    documentPathVars: new Set<string>(),
    normalizedVars: new Set<string>(),
  };
  const visit = (node: ts.Node): void => {
    if (isNormalizerImport(node)) state.imported = true;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      if (isDocumentJsonExpr(node.initializer)) state.documentPathVars.add(node.name.text);
      if (isNormalizerCall(node.initializer)) state.normalizedVars.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return state;
}

function writesDocumentJson(call: ts.CallExpression, documentPathVars: ReadonlySet<string>): boolean {
  const target = call.arguments[0];
  if (!target) return false;
  if (isDocumentJsonExpr(target)) return true;
  return ts.isIdentifier(target) && documentPathVars.has(target.text);
}

function scanDocumentWrites(
  sf: ts.SourceFile,
  documentPathVars: ReadonlySet<string>,
  normalizedVars: ReadonlySet<string>,
  errors: S.Violation[],
): { foundDocumentWrite: boolean; foundNormalizedWrite: boolean } {
  const state = { foundDocumentWrite: false, foundNormalizedWrite: false };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isWriteFileSyncCall(node) && writesDocumentJson(node, documentPathVars)) {
      state.foundDocumentWrite = true;
      const stringify = isJsonStringifyCall(node.arguments[1]);
      if (stringify && unwrapNormalizedArg(stringify.arguments[0], normalizedVars)) {
        state.foundNormalizedWrite = true;
      } else {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        S.add(
          errors,
          "G1/archify-normalize",
          ENGINE_FILE,
          line + 1,
          `writeFileSync for ${DOCUMENT_JSON} must serialize the result of ${NORMALIZER_FN}(...)`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return state;
}

function checkEngineCallsNormalizer(root: string, errors: S.Violation[]): void {
  const sf = parseFile(root, ENGINE_FILE);
  if (!sf) {
    S.add(errors, "G1/archify-normalize", ENGINE_FILE, 1, "Missing Archify engine file");
    return;
  }
  const { imported, documentPathVars, normalizedVars } = collectBindings(sf);
  if (!imported) {
    S.add(errors, "G1/archify-normalize", ENGINE_FILE, 1, `Must import ${NORMALIZER_FN} from ${NORMALIZER_SPEC}`);
  }
  const { foundDocumentWrite, foundNormalizedWrite } = scanDocumentWrites(sf, documentPathVars, normalizedVars, errors);
  if (!foundDocumentWrite || !foundNormalizedWrite) {
    S.add(
      errors,
      "G1/archify-normalize",
      ENGINE_FILE,
      1,
      `Must write ${DOCUMENT_JSON} using JSON.stringify(${NORMALIZER_FN}(...)) before invoking Archify`,
    );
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
