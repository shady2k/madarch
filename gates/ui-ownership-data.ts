import path from "node:path";
import ts from "typescript";
import { knownStrings, literalStrings, propertyName, valueParts } from "./fill-values.ts";
import { collectKinds, collectRelations } from "./fill-ownership.ts";
const ownerFile = /^plugins\/(?:entity\/[^/]+|platform\/automation-operations)\/src\//;
const platformFile =
  /^(?:packages\/graph-query|plugins\/(?:data\/graph-operations|platform\/(?:workspace|marketplace|fill)))\/src\//;
const metadataFile = /\/(?:schema|spec)\.ts$/;
const operationShape = /^[\w-]+(?:\.[\w-]+)+$/;
const operationSuffix = /\.(?:list|get|create|update|delete|schema|upsert|search|resolve)$/;
type Names = { fields: Set<string>; operations: Set<string>; prefixes: Set<string>; relations: Set<string> };
export type Ownership = Names & {
  kinds: Set<string>;
  statuses: Set<string>;
  missing: Set<string>;
  providerFields: Map<string, Set<string>>;
  platform: Set<string>;
};
export function collectOwnership(program: ts.Program, root: string): Ownership {
  const checker = program.getTypeChecker();
  const kinds = collectKinds(program, root, checker);
  const relations = collectRelations(program, root);
  const prefixes = new Set<string>();
  const providerFields = new Map<string, Set<string>>();
  const names: Ownership = {
    kinds,
    statuses: new Set<string>(),
    relations,
    fields: new Set<string>(),
    operations: new Set<string>(),
    prefixes,
    missing: new Set<string>(),
    providerFields,
    platform: new Set<string>(),
  };
  const providers = new Map<string, Set<string>>();
  for (const sf of program.getSourceFiles())
    collectSource(checker, sf, path.relative(root, sf.fileName), names, providers);
  for (const [file, local] of providers) {
    if (!local.size && file.startsWith("plugins/entity/")) names.missing.add(file);
    for (const prefix of local) prefixes.add(prefix);
  }
  for (const declared of providerFields.values()) for (const field of declared) names.fields.add(field);
  return names;
}
function collectSource(
  checker: ts.TypeChecker,
  sf: ts.SourceFile,
  file: string,
  names: Ownership,
  providers: Map<string, Set<string>>,
): void {
  if (platformFile.test(file))
    visitTree(sf, (node) => {
      collectOperation(checker, node, names.platform);
    });
  if (!ownerFile.test(file)) return;
  const provider = file.split("/").slice(0, 3).join("/");
  const local = providers.get(provider) ?? new Set<string>();
  const declared = names.providerFields.get(provider) ?? new Set<string>();
  providers.set(provider, local);
  names.providerFields.set(provider, declared);
  visitTree(sf, (node) => {
    collectOperation(checker, node, names.operations);
    const value = fieldDeclaration(checker, node);
    if (value && !collectFields(checker, value, declared)) names.missing.add(file);
    collectDeclaration(checker, node, local, names.relations, metadataFile.test(file));
    if (ts.isPropertyAssignment(node) && propertyName(checker, node.name) === "statuses")
      collectValues(checker, node.initializer, names.statuses);
  });
}
function visitTree(node: ts.Node, collect: (node: ts.Node) => void): void {
  collect(node);
  ts.forEachChild(node, (child) => {
    visitTree(child, collect);
  });
}
function fieldDeclaration(checker: ts.TypeChecker, node: ts.Node): ts.Expression | undefined {
  if (!ts.isObjectLiteralExpression(node)) return;
  const keys = node.properties.map((p) => p.name && propertyName(checker, p.name));
  if (!keys.some((key) => isPrefixKey(key, true))) return;
  const entry = node.properties[keys.indexOf("fields")];
  if (entry && ts.isPropertyAssignment(entry)) return entry.initializer;
  if (entry && ts.isShorthandPropertyAssignment(entry)) return entry.name;
  return undefined;
}
function collectDeclaration(
  checker: ts.TypeChecker,
  node: ts.Node,
  prefixes: Set<string>,
  relations: Set<string>,
  metadata: boolean,
): void {
  if (!ts.isPropertyAssignment(node)) return;
  const key = propertyName(checker, node.name);
  if (isPrefixKey(key, metadata)) knownStrings(checker, node.initializer).forEach((value) => prefixes.add(value));
  if (metadata && /^(relationType|in|out|relationTypes|keyOnly)$/.test(key ?? ""))
    collectValues(checker, node.initializer, relations);
}
function collectOperations(checker: ts.TypeChecker, node: ts.Expression, operations: Set<string>): void {
  knownStrings(checker, node)
    .filter((value) => operationShape.test(value))
    .forEach((value) => operations.add(value));
}
function collectValues(checker: ts.TypeChecker, node: ts.Expression, into: Set<string>): boolean {
  const type = checker.getTypeAtLocation(node);
  const values = literalStrings(type.getNumberIndexType() ?? type);
  for (const value of values) into.add(value);
  return values.length > 0;
}
function collectFields(checker: ts.TypeChecker, node: ts.Expression, fields: Set<string>): boolean {
  const type = checker.getTypeAtLocation(node);
  if (type.getNumberIndexType()) return collectFieldList(checker, node, fields);
  if (type.getStringIndexType()) return false;
  const members = type.getProperties();
  for (const member of members) fields.add(member.name);
  return (
    members.length > 0 ||
    [...expressionTree(checker, node)].some((value) => ts.isObjectLiteralExpression(value) && !value.properties.length)
  );
}
function collectFieldList(
  checker: ts.TypeChecker,
  node: ts.Expression,
  fields: Set<string>,
  seen = new Set<ts.Expression>(),
): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  const values = valueParts(checker, node);
  if (ts.isStringLiteralLike(node)) {
    fields.add(node.text);
    return true;
  }
  if (values.length || ts.isArrayLiteralExpression(node))
    return values.every((value) => collectFieldList(checker, value, fields, new Set(seen)));
  return collectValues(checker, node, fields);
}
export function domainRelation(value: string, names: Ownership): boolean {
  return /^(?:code|work|component|product)\.[\w.*-]+$/.test(value) || names.relations.has(value);
}
function collectOperation(checker: ts.TypeChecker, node: ts.Node, names: Set<string>): void {
  if (ts.isPropertyAssignment(node) && propertyName(checker, node.name) === "name")
    collectOperations(checker, node.initializer, names);
  if (!ts.isCallExpression(node) || !/^(?:define|operation|op)$/.test(node.expression.getText())) return;
  const arg = node.arguments[0];
  if (arg) collectOperations(checker, arg, names);
}
export function domainOperation(value: string, names: Ownership): boolean {
  return (
    names.operations.has(value) ||
    (!names.platform.has(value) && operationShape.test(value) && operationSuffix.test(value))
  );
}
export function domainType(value: string, names: Ownership): boolean {
  return names.prefixes.has(value) || names.kinds.has(value);
}
export function strings(checker: ts.TypeChecker, node: ts.Expression): string[] {
  const seen = new Set<ts.Node>();
  const visit = (value: ts.Expression): string[] => {
    if (seen.has(value)) return [];
    seen.add(value);
    if (ts.isTemplateExpression(value)) {
      return value.templateSpans.reduce(
        (prefixes, span) =>
          prefixes.flatMap((prefix) => visit(span.expression).map((text) => prefix + text + span.literal.text)),
        [value.head.text],
      );
    }
    return [...knownStrings(checker, value), ...valueParts(checker, value).flatMap(visit)];
  };
  return [...new Set(visit(node))];
}
const isPrefixKey = (key: string | undefined, metadata: boolean): boolean =>
  key === "prefix" || (metadata && key === "entityType");
export function expressionTree(checker: ts.TypeChecker, root: ts.Expression): Set<ts.Expression> {
  const nodes = new Set([root]);
  for (const node of nodes) for (const part of valueParts(checker, node)) nodes.add(part);
  return nodes;
}
