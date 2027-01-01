import ts from "typescript";
import { add, lineOf, parseTs, TS_EXTS, walkFiles, type Violation } from "./scan.ts";

export const ENTITY_TITLE_BODY_RULE = "entity/title-body-overlap";

const isSchemaVar = (node: ts.Node): node is ts.VariableDeclaration =>
  ts.isVariableDeclaration(node) &&
  ts.isIdentifier(node.name) &&
  (node.name.text === "schema" || node.name.text.endsWith("_TYPE_RULE")) &&
  ts.isVariableStatement(node.parent.parent) &&
  node.parent.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true;

const isFreezeCall = (node: ts.Expression): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "Object" &&
  node.expression.name.text === "freeze" &&
  node.arguments[0] !== undefined;

function unwrapExpr(expr: ts.Expression): ts.Expression {
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isParenthesizedExpression(expr)) {
    return unwrapExpr(expr.expression);
  }
  return isFreezeCall(expr) && expr.arguments[0] ? unwrapExpr(expr.arguments[0]) : expr;
}

function propName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

function getObjectProp(obj: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && propName(prop.name) === key) return unwrapExpr(prop.initializer);
  }
  return undefined;
}

function collectConsts(sf: ts.SourceFile): ReadonlyMap<string, ts.Expression> {
  const map = new Map<string, ts.Expression>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) map.set(decl.name.text, unwrapExpr(decl.initializer));
    }
  }
  return map;
}

function resolveExpr(expr: ts.Expression, consts: ReadonlyMap<string, ts.Expression>): ts.Expression {
  const unwrapped = unwrapExpr(expr);
  return ts.isIdentifier(unwrapped) ? (consts.get(unwrapped.text) ?? unwrapped) : unwrapped;
}

function bodyFieldNames(raw: ts.Expression, consts: ReadonlyMap<string, ts.Expression>): readonly string[] {
  const arr = resolveExpr(raw, consts);
  if (!ts.isArrayLiteralExpression(arr)) return [];
  const names: string[] = [];
  for (const el of arr.elements) {
    const item = resolveExpr(el, consts);
    if (!ts.isObjectLiteralExpression(item)) continue;
    const rawField = getObjectProp(item, "field");
    if (!rawField) continue;
    const field = resolveExpr(rawField, consts);
    if (ts.isStringLiteral(field) || ts.isNoSubstitutionTemplateLiteral(field)) {
      names.push(field.text);
    }
  }
  return names;
}

function checkSchemaObject(
  sf: ts.SourceFile,
  file: string,
  obj: ts.ObjectLiteralExpression,
  consts: ReadonlyMap<string, ts.Expression>,
  out: Violation[],
): void {
  const titleExpr = getObjectProp(obj, "titleField");
  const presExpr = getObjectProp(obj, "presentation");
  if (!titleExpr || !presExpr) return;
  const resolvedTitle = resolveExpr(titleExpr, consts);
  const resolvedPres = resolveExpr(presExpr, consts);
  if (!ts.isStringLiteral(resolvedTitle) && !ts.isNoSubstitutionTemplateLiteral(resolvedTitle)) return;
  if (!ts.isObjectLiteralExpression(resolvedPres)) return;
  const bodyExpr = getObjectProp(resolvedPres, "bodyFields");
  if (!bodyExpr) return;
  const titleField = resolvedTitle.text;
  const overlaps = bodyFieldNames(bodyExpr, consts).filter((field) => field === titleField);
  if (overlaps.length === 0) return;
  add(
    out,
    ENTITY_TITLE_BODY_RULE,
    file,
    lineOf(sf, resolvedTitle.getStart(sf)),
    `titleField "${titleField}" must not also appear in presentation.bodyFields (causes duplicate rendering)`,
  );
}

function schemaDeclarations(sf: ts.SourceFile): ts.VariableDeclaration[] {
  return sf.statements.flatMap((stmt) =>
    ts.isVariableStatement(stmt) ? stmt.declarationList.declarations.filter(isSchemaVar) : [],
  );
}

export function checkEntityTitleBody(root: string): Violation[] {
  const out: Violation[] = [];
  const files = walkFiles(root, TS_EXTS).filter((f) => f.startsWith("plugins/entity/") && f.includes("/src/"));
  for (const file of files) {
    const sf = parseTs(root, file);
    const consts = collectConsts(sf);
    for (const decl of schemaDeclarations(sf)) {
      if (!decl.initializer) continue;
      const init = unwrapExpr(decl.initializer);
      if (ts.isObjectLiteralExpression(init)) checkSchemaObject(sf, file, init, consts, out);
    }
  }
  return out;
}
