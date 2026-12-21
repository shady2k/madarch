import path from "node:path";
import ts from "typescript";
import { resolveSpec } from "./scan.ts";

export const isCompositionPath = (file: string): boolean => /^(plugins\/preset|apps)\//.test(file);
export const isFillPath = (file: string): boolean => /^plugins\/(fill|platform\/fill)\//.test(file);
export const isGraphDependency = (file: string): boolean => /(?:^|\/)packages\/contracts\/graph(?:\/|$)/.test(file);
const forbiddenFillDependency = (target: string): boolean =>
  isGraphDependency(target) ||
  /(?:^|\/)packages\/entity-runtime(?:\/|$)|^@madarch\/(contract-graph|entity-runtime)(?:\/|$)/.test(target);
const forbiddenExtractorDependency = (target: string): boolean =>
  /(?:^|\/)packages\/contracts\/(ai|operations)(?:\/|$)|^@madarch\/contract-(ai|operations)(?:\/|$)/.test(target);
const privateEntitySchema = /^plugins\/entity\/[^/]+\/src\/schema/;

const violatesExtractor = (spec: string, target: string | null): boolean =>
  forbiddenExtractorDependency(spec) || forbiddenExtractorDependency(target ?? "");
const violatesFill = (spec: string, target: string | null): boolean =>
  forbiddenFillDependency(spec) || forbiddenFillDependency(target ?? "");
const violatesSchema = (spec: string, target: string | null): boolean =>
  privateEntitySchema.test(target ?? spec) || /^@madarch\/plugin-[^/]+\/(?:src\/)?schema/.test(spec);

export function violatesFillImport(from: string, spec: string, target: string | null): boolean {
  if (from.startsWith("plugins/fill/") && violatesExtractor(spec, target)) return true;
  if (isFillPath(from)) return violatesFill(spec, target);
  return isCompositionPath(from) && violatesSchema(spec, target);
}

function moduleSpecifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isExternalModuleReference(node)) return node.expression;
  return undefined;
}

export function checkFillImport(
  root: string,
  file: string,
  opts: ts.CompilerOptions,
  node: ts.Node,
): string | undefined {
  const mod = moduleSpecifier(node);
  if (!mod || !ts.isStringLiteralLike(mod)) return undefined;
  const spec = mod.text;
  const resolved = resolveSpec(root, file, spec, opts);
  const target =
    resolved ?? (spec.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)) : null);
  return violatesFillImport(file, spec, target) ? spec : undefined;
}
