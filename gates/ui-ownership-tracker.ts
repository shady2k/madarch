import path from "node:path";
import ts from "typescript";
import { knownStrings } from "./fill-values.ts";
import { lineOf, resolveSpec } from "./scan.ts";
import type { Report } from "./ui-ownership-assets.ts";
const entityDir = /^plugins\/entity\//;
const objectPage = /^plugins\/view\/object-page\//;
const trackerDir = /^plugins\/view\/tracker\//;
const trackerPackage = /^@madarch\/plugin-(?:[\w-]+-)?tracker(?:\/|$)/;
const slotValue = /^Ui(?:Contribution|Module|Slots|Token|ObjectExtension)$/;
export function trackerScope(file: string): boolean {
  return entityDir.test(file) || objectPage.test(file) || trackerDir.test(file);
}
function importSpecifier(node: ts.Node): ts.Expression | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  if (importCall(callee)) return node.arguments[0];
  return undefined;
}
function contractViolation(file: string, resolved: string, spec: string): boolean {
  if (trackerDir.test(file)) {
    return (
      (/^plugins\//.test(resolved) && !trackerDir.test(resolved)) ||
      (spec.startsWith("@madarch/plugin-") && !trackerPackage.test(spec))
    );
  }
  return trackerDir.test(resolved) || trackerPackage.test(spec);
}
export function checkTracker(root: string, file: string, sf: ts.SourceFile, program: ts.Program, report: Report): void {
  const options = program.getCompilerOptions();
  const checker = program.getTypeChecker();
  const visit = (node: ts.Node): void => {
    const spec = importSpecifier(node);
    if (spec) {
      for (const name of knownStrings(checker, spec)) {
        const resolved = resolveSpec(root, file, name, options) ?? path.posix.join(path.posix.dirname(file), name);
        if (contractViolation(file, resolved, name)) report("tracker-dependency", lineOf(sf, spec.getStart(sf)), name);
      }
    }
    if (!entityDir.test(file) && isSecondRegistry(checker, node))
      report("tracker-registry", lineOf(sf, node.getStart(sf)), "Use @madarch/contract-ui slots");
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
function isSecondRegistry(checker: ts.TypeChecker, node: ts.Node): boolean {
  if (!ts.isVariableDeclaration(node) && !ts.isPropertyDeclaration(node)) return false;
  const type = checker.getTypeAtLocation(node.name);
  const entry = type.getStringIndexType();
  if (entry && fromUiContract(entry)) return true;
  return (
    signatures(checker, type, "get").some((sig) => fromUiContract(sig.getReturnType())) ||
    signatures(checker, type, "add").some((sig) =>
      sig.parameters.some((param) => fromUiContract(checker.getTypeOfSymbolAtLocation(param, node))),
    )
  );
}
function signatures(checker: ts.TypeChecker, type: ts.Type, name: string): readonly ts.Signature[] {
  const method = type.getProperty(name);
  return method ? checker.getTypeOfSymbol(method).getCallSignatures() : [];
}
function fromUiContract(type: ts.Type): boolean {
  return (
    [type.aliasSymbol, type.getSymbol()].some(
      (symbol) =>
        symbol &&
        slotValue.test(symbol.name) &&
        symbol.declarations?.some((d) => /\/packages\/contracts\/ui\/src\//.test(d.getSourceFile().fileName)),
    ) ||
    (type.isUnionOrIntersection() && type.types.some(fromUiContract))
  );
}
const importCall = (callee: ts.Expression): boolean =>
  callee.kind === ts.SyntaxKind.ImportKeyword || callee.getText() === "require";

export function checkTrackerManifest(file: string, pkg: Record<string, unknown>, report: Report): void {
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = pkg[field];
    if (!deps || typeof deps !== "object") continue;
    for (const name of Object.keys(deps)) {
      if (contractViolation(file, "", name)) report("tracker-dependency", 1, name);
    }
  }
}
