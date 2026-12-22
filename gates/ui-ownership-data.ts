import path from "node:path";
import ts from "typescript";
import { knownStrings, literalStrings, propertyName, valueParts } from "./fill-values.ts";
import { collectKinds, collectRelations } from "./fill-ownership.ts";
const ownerFile = /^plugins\/(?:entity\/[^/]+|platform\/automation-operations)\/src\//;
const platformFile =
  /^(?:packages\/graph-query|plugins\/(?:data\/graph-operations|platform\/(?:workspace|marketplace)))\/src\//;
const metadataFile = /\/(?:schema|spec)\.ts$/;
const operationShape = /^[\w-]+(?:\.[\w-]+)+$/;
const operationSuffix = /\.(?:list|get|create|update|delete|schema|upsert|search|resolve)$/;
type Names = { fields: Set<string>; operations: Set<string>; prefixes: Set<string>; relations: Set<string> };
export type Ownership = Names & { kinds: Set<string>; missing: Set<string>; platform: Set<string> };
export function collectOwnership(program: ts.Program, root: string): Ownership {
  const checker = program.getTypeChecker();
  const kinds = collectKinds(program, root, checker);
  const relations = collectRelations(program, root);
  const fields = new Set<string>();
  const operations = new Set<string>();
  const prefixes = new Set<string>();
  const providers = new Map<string, boolean>();
  const platform = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    const file = path.relative(root, sf.fileName);
    const builtin = platformFile.test(file);
    if (!builtin && !ownerFile.test(file)) continue;
    const local = new Set<string>();
    const visit = (node: ts.Node): void => {
      const names = builtin ? platform : operations;
      collectOperation(checker, node, names);
      if (!builtin)
        collectDeclaration(checker, node, { fields, operations, prefixes: local, relations }, metadataFile.test(file));
      ts.forEachChild(node, visit);
    };
    visit(sf);
    for (const prefix of local) prefixes.add(prefix);
    const provider = /^plugins\/entity\/[^/]+/.exec(file)?.[0];
    if (provider) providers.set(provider, Boolean(providers.get(provider) || local.size));
  }
  const missing = new Set([...providers].filter(([, found]) => !found).map(([file]) => file));
  return { kinds, relations, fields, operations, prefixes, missing, platform };
}
function collectDeclaration(checker: ts.TypeChecker, node: ts.Node, names: Names, metadata: boolean): void {
  if (!ts.isPropertyAssignment(node)) return;
  const key = propertyName(checker, node.name);
  if (isPrefixKey(key, metadata)) knownStrings(checker, node.initializer).forEach((value) => names.prefixes.add(value));
  if (metadata) collectMetadata(checker, key ?? "", node.initializer, names);
}
function collectMetadata(checker: ts.TypeChecker, key: string, value: ts.Expression, names: Names): void {
  if (key === "fields") collectFields(checker, value, names.fields);
  if (/^(relationType|in|out|relationTypes|keyOnly)$/.test(key)) collectValues(checker, value, names.relations);
}
function collectOperations(checker: ts.TypeChecker, node: ts.Expression, operations: Set<string>): void {
  knownStrings(checker, node)
    .filter((value) => operationShape.test(value))
    .forEach((value) => operations.add(value));
}
function collectValues(checker: ts.TypeChecker, node: ts.Expression, into: Set<string>): void {
  const type = checker.getTypeAtLocation(node);
  for (const value of literalStrings(type.getNumberIndexType() ?? type)) into.add(value);
}
function collectFields(checker: ts.TypeChecker, node: ts.Expression, fields: Set<string>): void {
  const type = checker.getTypeAtLocation(node);
  const values = strings(checker, node);
  for (const field of values.length ? values : type.getProperties().map((member) => member.name)) fields.add(field);
}
export function domainRelation(value: string, names: Ownership): boolean {
  return (
    /^(?:code|work|component|product)\.[\w.*-]+$/.test(value) || (value.includes(".") && names.relations.has(value))
  );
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
export function domainRoute(value: string, names: Ownership): boolean {
  const segments = value.replace(/^#?\/?/, "").split("/");
  return segments.some(
    (segment, index) => index > 0 && (domainOperation(segment, names) || domainType(segment, names)),
  );
}
export function domainLocale(key: string, names: Ownership): boolean {
  const field = /^(?:field-|value-)([^:]+)(?::|$)/.exec(key)?.[1];
  return key.startsWith("rel-") || (field !== undefined && names.fields.has(field));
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
export function mapKeys(checker: ts.TypeChecker, entries: ts.Expression | undefined): string[] {
  if (!entries || !ts.isArrayLiteralExpression(entries)) return [];
  return entries.elements.flatMap((entry) =>
    ts.isArrayLiteralExpression(entry) && entry.elements[0] ? strings(checker, entry.elements[0]) : [],
  );
}
const isPrefixKey = (key: string | undefined, metadata: boolean): boolean =>
  key === "prefix" || (metadata && key === "entityType");
// Structural fields read from the graph-query result and entity-runtime schemaView, respectively.
const platformFields: readonly [string, string, readonly string[]][] = [
  ["/plugins/interface/cli/src/graph.ts", "formatGraph", ["status", "text"]],
  ["/plugins/view/catalog/src/model.ts", "kindLabel", ["type"]],
];
export function platformField(node: ts.Node, key: string): boolean {
  if (!ts.isIdentifier(node) || node.text !== "row") return false;
  const name = ts.findAncestor(node, ts.isFunctionDeclaration)?.name?.text;
  const file = node.getSourceFile().fileName;
  return platformFields.some(
    ([source, owner, fields]) => file.endsWith(source) && name === owner && fields.includes(key),
  );
}
