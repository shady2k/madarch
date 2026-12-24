import path from "node:path";
import ts from "typescript";
import { entityLabelKeys, missingEntityLabels } from "../packages/contracts/i18n/src/entity.ts";
import { add, loadTsOptions, type Violation } from "./scan.ts";

function strings(type: ts.Type, checker: ts.TypeChecker): string[] {
  if (type.flags & ts.TypeFlags.Never) return [];
  if (type.isStringLiteral()) return [type.value];
  if (type.isUnion()) return type.types.flatMap((part) => strings(part, checker));
  const element = checker.isTupleType(type) || checker.isArrayType(type) ? type.getNumberIndexType() : undefined;
  if (element) return strings(element, checker);
  throw new Error(`Expected declared string literals, got ${checker.typeToString(type)}`);
}

function schemaReader(node: ts.Node, checker: ts.TypeChecker) {
  const prop = (type: ts.Type, name: string) => {
    const symbol = type.getProperty(name);
    return symbol && checker.getTypeOfSymbolAtLocation(symbol, node);
  };
  const read = (type: ts.Type, name: string) => {
    const value = prop(type, name);
    return value ? strings(value, checker) : [];
  };
  return { prop, read };
}

function fieldLabels(schema: ts.Type, fields: ts.Type, node: ts.Node, checker: ts.TypeChecker) {
  const { prop, read } = schemaReader(node, checker);
  const legacy = checker.isTupleType(fields) || checker.isArrayType(fields);
  const names = legacy ? strings(fields, checker) : fields.getProperties().map(({ name }) => name);
  const values = ["statuses", "priorities", "formats", "componentKinds"].flatMap((name) => read(schema, name));
  if (!legacy) {
    for (const name of names) {
      const field = prop(fields, name);
      if (field) values.push(...read(field, "enum"), ...read(field, "values"));
    }
  }
  return { names, values };
}

function keys(schema: ts.Type, node: ts.Node, checker: ts.TypeChecker): readonly string[] {
  const { prop, read } = schemaReader(node, checker);
  const fields = prop(schema, "fields");
  const relations = prop(schema, "relations");
  if (!fields || !relations || !prop(relations, "out") || !prop(relations, "in")) {
    throw new Error("Expected fields and both relation lists");
  }
  const { names, values } = fieldLabels(schema, fields, node, checker);
  return entityLabelKeys(names, values, [
    ...["out", "in", "keyOnly"].flatMap((name) => read(relations, name)),
    ...read(prop(schema, "keyEdge") ?? checker.getNeverType(), "relationType"),
  ]);
}

const schemaDeclaration = (node: ts.Node): node is ts.VariableDeclaration =>
  ts.isVariableDeclaration(node) &&
  ts.isIdentifier(node.name) &&
  (node.name.text === "schema" || node.name.text.endsWith("_TYPE_RULE")) &&
  ts.isVariableStatement(node.parent.parent) &&
  node.parent.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true;

type Dictionaries = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

export function runEntityLocales(root: string, files: readonly string[], plugins: ReadonlyMap<string, Dictionaries>) {
  const out: Violation[] = [];
  const sources = files.filter((file) => file.startsWith("plugins/entity/"));
  if (!sources.length) return out;
  const program = ts.createProgram(
    sources.map((file) => path.join(root, file)),
    {
      ...loadTsOptions(root),
      types: [],
    },
  );
  const checker = program.getTypeChecker();
  const groups = new Map<string, string[]>();
  for (const file of sources) {
    const dir = file.split("/").slice(0, 3).join("/");
    const group = groups.get(dir) ?? [];
    group.push(file);
    groups.set(dir, group);
  }
  for (const [dir, group] of groups) {
    const schemas = group.flatMap((file) => declarations(program.getSourceFile(path.join(root, file))));
    if (!schemas.length) add(out, "i18n/unreadable-entity-schema", dir, 1, "Missing entity schema declaration");
    const dictionaries = Object.fromEntries(plugins.get(dir) ?? []);
    for (const node of schemas) checkSchema(node, checker, dictionaries, dir, out);
  }
  return out;
}

function declarations(source: ts.SourceFile | undefined): ts.VariableDeclaration[] {
  return (source?.statements ?? []).flatMap((statement) =>
    ts.isVariableStatement(statement) ? statement.declarationList.declarations.filter(schemaDeclaration) : [],
  );
}

function checkSchema(
  node: ts.VariableDeclaration,
  checker: ts.TypeChecker,
  dictionaries: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  dir: string,
  out: Violation[],
): void {
  try {
    const required = keys(checker.getTypeAtLocation(node.name), node, checker);
    for (const { language, key } of missingEntityLabels(required, dictionaries)) {
      add(out, "i18n/missing-entity-label", `${dir}/locales/${language}.json`, 1, `Missing translation: ${key}`);
    }
  } catch (error) {
    const file = `${dir}/src/${path.basename(node.getSourceFile().fileName)}`;
    add(out, "i18n/unreadable-entity-schema", file, 1, String(error));
  }
}
