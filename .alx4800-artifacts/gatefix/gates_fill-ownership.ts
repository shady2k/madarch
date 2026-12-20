import path from "node:path";
import ts from "typescript";
import { isMutableReference, literalStrings, propertyName, resolveSymbol, valueParts } from "./fill-values.ts";

const metadataFile = /^plugins\/entity\/[^/]+\/src\/(schema|spec|index)\.ts$/;
const entityEntry = /^plugins\/entity\/[^/]+\/src\/index\.ts$/;
const namespaced = /^[\w-]+(?:\.[\w-]+)+$/;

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
    if (!metadataFile.test(path.relative(root, sf.fileName))) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && /^(relationType|in|out|relationTypes)$/.test(node.name.getText()))
        collectRelationValues(node.initializer, relations);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return relations;
}

function collectRelationValues(node: ts.Node, relations: Set<string>): void {
  if (ts.isStringLiteralLike(node) && namespaced.test(node.text)) relations.add(node.text);
  if (ts.isArrayLiteralExpression(node))
    node.elements.forEach((element) => {
      collectRelationValues(element, relations);
    });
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

type Flow =
  | { readonly param: ts.ParameterDeclaration; readonly path: readonly string[] }
  | { readonly expr: ts.Expression };

function unwrapExpr(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return unwrapExpr(node.expression);
  return node;
}

function flowOf(checker: ts.TypeChecker, node: ts.Expression, path: readonly string[]): Flow | undefined {
  const inner = unwrapExpr(node);
  if (path.length === 0) return { expr: inner };
  if (ts.isObjectLiteralExpression(inner)) return flowFromObject(checker, inner, path);
  if (ts.isPropertyAccessExpression(inner)) return flowOf(checker, inner.expression, [inner.name.text, ...path]);
  if (ts.isCallExpression(inner) && inner.expression.getText() === "Object.freeze" && inner.arguments[0])
    return flowOf(checker, inner.arguments[0], path);
  if (!ts.isIdentifier(inner)) return undefined;
  const decl = resolveSymbol(checker, inner)?.valueDeclaration;
  if (decl && ts.isParameter(decl)) return { param: decl, path };
  if (decl && ts.isVariableDeclaration(decl) && decl.initializer) return flowOf(checker, decl.initializer, path);
  return undefined;
}

function flowFromObject(
  checker: ts.TypeChecker,
  obj: ts.ObjectLiteralExpression,
  path: readonly string[],
): Flow | undefined {
  const [prop, ...rest] = path;
  for (const member of obj.properties) {
    if (ts.isSpreadAssignment(member)) {
      const flow = flowOf(checker, member.expression, path);
      if (flow) return flow;
    }
    const named = ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member);
    if (named && propertyName(checker, member.name) === prop)
      return flowOf(checker, ts.isPropertyAssignment(member) ? member.initializer : member.name, rest);
  }
  return undefined;
}

function callSitesOwner(
  checker: ts.TypeChecker,
  root: string,
  program: ts.Program | undefined,
  flow: { readonly param: ts.ParameterDeclaration; readonly path: readonly string[] },
  ancestors: ReadonlySet<ts.Node>,
): boolean {
  const fn = flow.param.parent;
  if (!program || !ts.isFunctionDeclaration(fn) || !fn.name) return false;
  const target = resolveSymbol(checker, fn.name);
  const index = fn.parameters.indexOf(flow.param);
  if (!target || index < 0) return false;
  let calls = 0;
  let ok = true;
  for (const sf of program.getSourceFiles()) {
    const visit = (node: ts.Node): void => {
      if (ok && ts.isCallExpression(node) && resolveSymbol(checker, node.expression) === target) {
        calls++;
        const arg = node.arguments[index];
        const resolved = arg ? flowOf(checker, arg, flow.path) : undefined;
        if (!resolved || "param" in resolved || !hasOwnerKinds(checker, root, resolved.expr, ancestors, program))
          ok = false;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return calls > 0 && ok;
}

export function hasOwnerKinds(
  checker: ts.TypeChecker,
  root: string,
  value: ts.Expression,
  ancestors = new Set<ts.Node>(),
  program?: ts.Program,
): boolean {
  if (ancestors.has(value) || isMutableReference(checker, value)) return false;
  if (ts.isStringLiteralLike(value)) return value.text === "*";
  if (ownerImport(checker, root, value)) return true;
  if (ts.isPropertyAccessExpression(value)) {
    const flow = flowOf(checker, value.expression, [value.name.text]);
    if (flow)
      return "param" in flow
        ? callSitesOwner(checker, root, program, flow, ancestors)
        : hasOwnerKinds(checker, root, flow.expr, ancestors, program);
  }
  const parts = valueParts(checker, value);
  if (parts.length === 0) return ts.isArrayLiteralExpression(value);
  const seen = new Set([...ancestors, value]);
  return parts.every((part) => hasOwnerKinds(checker, root, part, seen, program));
}
