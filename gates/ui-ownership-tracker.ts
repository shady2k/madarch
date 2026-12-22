import path from "node:path";
import ts from "typescript";
import { knownStrings } from "./fill-values.ts";
import { lineOf, resolveSpec } from "./scan.ts";
import type { Report } from "./ui-ownership-assets.ts";
const entityDir = /^plugins\/entity\//;
const objectPage = /^plugins\/view\/object-page\//;
const trackerDir = /^plugins\/view\/tracker\//;
const trackerPackage = /^@madarch\/plugin-(?:[\w-]+-)?tracker(?:\/|$)/;
const slotValue = /\bUi(?:Contribution|Module|Slots|Token|ObjectExtension)\b/;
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
    if (!entityDir.test(file) && isSecondRegistry(node))
      report("tracker-registry", lineOf(sf, node.getStart(sf)), "Use @madarch/contract-ui slots");
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
function isSecondRegistry(node: ts.Node): boolean {
  return (
    ts.isNewExpression(node) &&
    /^(?:Map|Set|WeakMap)$/.test(node.expression.getText()) &&
    !!node.typeArguments?.some((type) => slotValue.test(type.getText()))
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
