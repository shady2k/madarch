import path from "node:path";
import ts from "typescript";
import { entityLabelKeys, missingEntityLabels } from "../packages/contracts/i18n/src/entity.ts";
import { RELATION_LABEL_KEY_RE, schemaPresentation } from "../packages/contracts/ui/src/type-presentation.ts";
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

function checkOwnedRelationKeys(
  allowed: ReadonlySet<string>,
  dictionaries: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  dir: string,
  out: Violation[],
): void {
  for (const [language, dict] of Object.entries(dictionaries)) {
    for (const key of Object.keys(dict)) {
      const match = RELATION_LABEL_KEY_RE.exec(key);
      if (!match?.[1]) continue;
      const decoded = safeDecode(match[1]);
      if (!allowed.has(match[1]) && !allowed.has(decoded)) {
        add(
          out,
          "i18n/foreign-relation-label",
          `${dir}/locales/${language}.json`,
          1,
          `Relation label does not belong to this entity schema: ${key}`,
        );
      }
    }
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function checkForeignRelationLabels(plugins: ReadonlyMap<string, Dictionaries>, out: Violation[]): void {
  for (const [dir, dictionaries] of plugins) {
    if (dir.startsWith("plugins/entity/")) continue;
    for (const [language, dict] of dictionaries) {
      checkNonEntityDictionary(dir, language, dict, out);
    }
  }
}

function checkNonEntityDictionary(
  dir: string,
  language: string,
  dict: Readonly<Record<string, unknown>>,
  out: Violation[],
): void {
  for (const key of Object.keys(dict)) {
    if (!RELATION_LABEL_KEY_RE.test(key)) continue;
    add(
      out,
      "i18n/foreign-relation-label",
      `${dir}/locales/${language}.json`,
      1,
      `Relation label must live in the owning entity plugin: ${key}`,
    );
  }
}

function declaredRelations(schema: ts.Type, node: ts.Node, checker: ts.TypeChecker): Set<string> {
  const { prop, read } = schemaReader(node, checker);
  const relations = prop(schema, "relations");
  if (!relations) return new Set();
  return new Set([
    ...["out", "in", "keyOnly"].flatMap((name) => read(relations, name)),
    ...read(prop(schema, "keyEdge") ?? checker.getNeverType(), "relationType"),
  ]);
}

function hasNonEmpty(dict: Readonly<Record<string, unknown>> | undefined, key: string): boolean {
  const value = dict && Object.hasOwn(dict, key) ? dict[key] : undefined;
  return typeof value === "string" && value.trim().length > 0;
}

function checkFieldPurposes(
  fields: readonly string[],
  dictionaries: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  dir: string,
  out: Violation[],
): void {
  for (const language of ["en", "ru"] as const) {
    const local = dictionaries[language];
    const shared = schemaPresentation.locales[language] as Readonly<Record<string, unknown>>;
    for (const field of fields) {
      const key = `field-${encodeURIComponent(field)}-purpose`;
      if (!hasNonEmpty(local, key) && !hasNonEmpty(shared, key)) {
        add(out, "i18n/missing-field-purpose", `${dir}/locales/${language}.json`, 1, `Missing field purpose: ${key}`);
      }
    }
  }
}

function collectBaseFieldKeys(locales: Readonly<Record<string, Readonly<Record<string, unknown>>>>): Set<string> {
  const keys = new Set<string>();
  for (const language of ["en", "ru"] as const) {
    for (const key of Object.keys(locales[language] ?? {})) {
      if (key.startsWith("field-") && !key.endsWith("-purpose")) keys.add(key);
    }
  }
  return keys;
}

export function checkSchemaPresentationFieldPurposes(
  out: Violation[],
  locales: Readonly<Record<string, Readonly<Record<string, unknown>>>> = schemaPresentation.locales,
): void {
  const baseKeys = collectBaseFieldKeys(locales);
  for (const language of ["en", "ru"] as const) {
    for (const key of baseKeys) {
      const purposeKey = `${key}-purpose`;
      if (hasNonEmpty(locales[language], purposeKey)) continue;
      add(
        out,
        "i18n/missing-field-purpose",
        "packages/contracts/ui/src/type-presentation.ts",
        1,
        `Missing shared field purpose (${language}): ${purposeKey}`,
      );
    }
  }
}

function declaredFields(schema: ts.Type, node: ts.Node, checker: ts.TypeChecker): readonly string[] {
  const { prop } = schemaReader(node, checker);
  const fields = prop(schema, "fields");
  if (!fields) return [];
  return fieldLabels(schema, fields, node, checker).names;
}

function checkSchema(
  node: ts.VariableDeclaration,
  checker: ts.TypeChecker,
  dictionaries: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  dir: string,
  out: Violation[],
): void {
  try {
    const type = checker.getTypeAtLocation(node.name);
    const required = keys(type, node, checker);
    for (const { language, key } of missingEntityLabels(required, dictionaries)) {
      add(out, "i18n/missing-entity-label", `${dir}/locales/${language}.json`, 1, `Missing translation: ${key}`);
    }
    checkFieldPurposes(declaredFields(type, node, checker), dictionaries, dir, out);
    checkOwnedRelationKeys(declaredRelations(type, node, checker), dictionaries, dir, out);
  } catch (error) {
    const file = `${dir}/src/${path.basename(node.getSourceFile().fileName)}`;
    add(out, "i18n/unreadable-entity-schema", file, 1, String(error));
  }
}
