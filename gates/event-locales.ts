import path from "node:path";
import ts from "typescript";
import { add, CODE_EXTS, lineOf, parseTs, walkFiles, type Violation } from "./scan.ts";

type Locales = ReadonlyMap<string, Readonly<Record<string, unknown>>>;
const sourceFile = /^(?:plugins\/[^/]+|packages\/contracts)\/[^/]+\/src\//;
const property = (node: ts.ObjectLiteralExpression, key: string) =>
  node.properties.find((prop) => prop.name?.getText().replace(/^['"]|['"]$/g, "") === key);

function hasLocaleImport(source: ts.SourceFile, node: ts.Expression, dir: string, language: string): boolean {
  if (!ts.isObjectLiteralExpression(node)) return false;
  const prop = property(node, language);
  const name =
    prop && (ts.isShorthandPropertyAssignment(prop) ? prop.name : ts.isPropertyAssignment(prop) && prop.initializer);
  if (!name || !ts.isIdentifier(name)) return false;
  return source.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return false;
    return (
      statement.importClause?.name?.text === name.text &&
      path.posix.join(path.posix.dirname(source.fileName), statement.moduleSpecifier.text) ===
        `${dir}/locales/${language}.json`
    );
  });
}

function checkEventText(
  topic: string,
  language: string,
  dictionary: Readonly<Record<string, unknown>> | undefined,
  report: (message: string) => void,
) {
  for (const field of ["title", "description"]) {
    const key = `${topic}.${field}`;
    const value = dictionary?.[key];
    if (typeof value !== "string" || !value.trim() || value === topic || value === key) report(`${language}: ${key}`);
  }
}

const eventTopic = (node: ts.Expression | undefined) =>
  node && ts.isStringLiteralLike(node) && node.text.trim() ? node.text : undefined;

function checkEvent(source: ts.SourceFile, node: ts.CallExpression, locales: Locales | undefined, out: Violation[]) {
  const topic = eventTopic(node.arguments[0]);
  const dictionaries = node.arguments[1];
  const graph = source.fileName === "packages/contracts/graph/src/events.ts";
  const dir = source.fileName.split("/").slice(0, 3).join("/");
  const report = (message: string) => {
    add(out, "i18n/missing-event-locales", source.fileName, lineOf(source, node.getStart(source)), message);
  };
  if (!topic) {
    report("Event topic must be a nonempty literal");
    return;
  }
  for (const language of ["en", "ru"]) {
    if (graph || (dictionaries && hasLocaleImport(source, dictionaries, dir, language)))
      checkEventText(topic, language, locales?.get(language), report);
    else report(`${topic}: import ${language} from ${dir}/locales/${language}.json`);
  }
}

function isEventConstructor(source: ts.SourceFile, node: ts.Node): boolean {
  const owner = ts.findAncestor(node, ts.isFunctionDeclaration)?.name?.text;
  return (
    (source.fileName === "packages/contracts/graph/src/events.ts" && owner === "graphEvent") ||
    (source.fileName === "packages/contracts/event-log/src/index.ts" && owner === "localizedEvent")
  );
}

function rejectInlineEvent(node: ts.Node, source: ts.SourceFile, out: Violation[]) {
  if (!ts.isObjectLiteralExpression(node) || isEventConstructor(source, node)) return;
  const slot = property(node, "slot");
  if (!slot || !ts.isPropertyAssignment(slot) || !ts.isStringLiteralLike(slot.initializer)) return;
  if (slot.initializer.text === "event")
    add(
      out,
      "i18n/missing-event-locales",
      source.fileName,
      lineOf(source, slot.getStart(source)),
      "Declare events with localizedEvent and owner dictionaries",
    );
}

export function runEventLocales(root: string, owners: ReadonlyMap<string, Locales>): Violation[] {
  const out: Violation[] = [];
  for (const file of walkFiles(root, CODE_EXTS).filter((candidate) => sourceFile.test(candidate))) {
    const source = parseTs(root, file);
    const dir = file.split("/").slice(0, 3).join("/");
    function visit(node: ts.Node): void {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        ["localizedEvent", "graphEvent"].includes(node.expression.text)
      )
        checkEvent(source, node, owners.get(dir), out);
      rejectInlineEvent(node, source, out);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return out;
}
