import path from "node:path";
import ts from "typescript";
import { isMutableReference, literalStrings, resolveSymbol, valueParts } from "./fill-values.ts";
import { memberOwner } from "./fill-di.ts";

const metadataFile = /^plugins\/entity\/[^/]+\/src\/(schema|spec|index)\.ts$/;
const relationFile = /^plugins\/entity\/[^/]+\/src\/(schema|spec|index|store)\.ts$/;
const entityEntry = /^plugins\/entity\/[^/]+\/src\/index\.ts$/;
const namespaced = /^[\w-]+(?:\.[\w-]+)+$/;

export function collectEntityPrefixes(program: ts.Program, root: string): Set<string> {
  const prefixes = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    if (!metadataFile.test(path.relative(root, sf.fileName))) continue;
    const visit = (node: ts.Node): void => {
      if (
        ts.isPropertyAssignment(node) &&
        node.name.getText().replace(/^["']|["']$/g, "") === "prefix" &&
        ts.isStringLiteralLike(node.initializer) &&
        node.initializer.text.trim()
      )
        prefixes.add(node.initializer.text.trim());
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return prefixes;
}

export function collectKinds(program: ts.Program, root: string, checker: ts.TypeChecker): Set<string> {
  const kinds = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    if (!metadataFile.test(path.relative(root, sf.fileName))) continue;
    const module = checker.getSymbolAtLocation(sf);
    if (!module) continue;
    for (const symbol of checker.getExportsOfModule(module)) addKinds(checker, kinds, symbol);
  }
  return kinds;
}

function addKinds(checker: ts.TypeChecker, kinds: Set<string>, symbol: ts.Symbol): void {
  for (const kind of metadataKinds(checker, checker.getTypeOfSymbol(symbol), symbol.name)) {
    if (namespaced.test(kind)) kinds.add(kind);
  }
}

function metadataKinds(checker: ts.TypeChecker, type: ts.Type, name: string): string[] {
  const kinds = /kind$/i.test(name) ? literalStrings(type) : [];
  for (const key of ["kind", "entityKind", "entityType"]) {
    const member = type.getProperty(key);
    if (member) kinds.push(...literalStrings(checker.getTypeOfSymbol(member)));
  }
  return kinds;
}

export function collectRelations(program: ts.Program, root: string): Set<string> {
  const relations = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    if (!relationFile.test(path.relative(root, sf.fileName))) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && /^(relationType|in|out|relationTypes)$/.test(node.name.getText()))
        collectRelationValues(node.initializer, relations);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return relations;
}
function unwrapRelationNode(node: ts.Node): ts.Node | undefined {
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) {
    return node.expression;
  }
  if (ts.isCallExpression(node) && node.expression.getText() === "Object.freeze") return node.arguments[0];
  return undefined;
}
function collectRelationValues(node: ts.Node, relations: Set<string>): void {
  const inner = unwrapRelationNode(node);
  if (inner) {
    collectRelationValues(inner, relations);
    return;
  }
  if (ts.isStringLiteralLike(node) && node.text.length > 0) relations.add(node.text);
  if (ts.isArrayLiteralExpression(node)) {
    node.elements.forEach((el) => {
      collectRelationValues(el, relations);
    });
  }
}
function publicOwnerExport(checker: ts.TypeChecker, root: string, candidate: ts.Node): boolean {
  const symbol = resolveSymbol(checker, candidate);
  if (!symbol) return false;
  return (
    symbol.declarations?.some((d) => {
      const sf = d.getSourceFile();
      const relative = path.relative(root, sf.fileName);
      if (!metadataFile.test(relative)) return false;
      const entry = candidate.getSourceFile().fileName;
      return entry !== sf.fileName && hasPublicExport(checker, relative, sf, symbol);
    }) ?? false
  );
}

function hasPublicExport(checker: ts.TypeChecker, relative: string, sf: ts.SourceFile, target: ts.Symbol): boolean {
  if (!entityEntry.test(relative)) return false;
  const module = checker.getSymbolAtLocation(sf);
  return !!module && checker.getExportsOfModule(module).some((exported) => exported === target);
}

function ownerImport(checker: ts.TypeChecker, root: string, node: ts.Expression): boolean {
  if (publicOwnerExport(checker, root, node)) return true;
  if (ts.isPropertyAccessExpression(node)) return ownerImport(checker, root, node.expression);
  const symbol = checker.getSymbolAtLocation(node);
  return symbol?.declarations?.some((decl) => importFromEntity(checker, root, decl)) ?? false;
}

function importFromEntity(checker: ts.TypeChecker, root: string, decl: ts.Declaration): boolean {
  if (!ts.isImportSpecifier(decl) && !ts.isNamespaceImport(decl)) return false;
  const clause = ts.isImportSpecifier(decl) ? decl.parent.parent : decl.parent;
  const module = checker.getSymbolAtLocation(clause.parent.moduleSpecifier);
  return module?.declarations?.some((d) => entityEntry.test(path.relative(root, d.getSourceFile().fileName))) ?? false;
}

function blocked(checker: ts.TypeChecker, value: ts.Expression, ancestors: ReadonlySet<ts.Node>): boolean {
  return ancestors.has(value) || isMutableReference(checker, value);
}
export function hasOwnerKinds(
  checker: ts.TypeChecker,
  root: string,
  value: ts.Expression,
  ancestors: ReadonlySet<ts.Node> = new Set<ts.Node>(),
  program?: ts.Program,
): boolean {
  if (blocked(checker, value, ancestors)) return false;
  if (ts.isStringLiteralLike(value)) return value.text === "*";
  if (ownerImport(checker, root, value)) return true;
  if (ts.isPropertyAccessExpression(value)) {
    const owned = memberOwner(checker, value, program, ancestors, (expr, seen) =>
      hasOwnerKinds(checker, root, expr, seen, program),
    );
    if (owned !== undefined) return owned;
  }
  const parts = valueParts(checker, value);
  if (parts.length === 0) return ts.isArrayLiteralExpression(value);
  const seen = new Set([...ancestors, value]);
  return parts.every((part) => hasOwnerKinds(checker, root, part, seen, program));
}
