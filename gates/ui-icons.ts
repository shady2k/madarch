import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, lineOf, parseTs, STRICT_EXTS, walkFiles } from "./scan.ts";
import type { Violation } from "./scan.ts";

export const ICON_REGISTRY_FILE = "plugins/ui/icon/src/browser.tsx";
const RULE_UNKNOWN = "ui/unknown-icon";
const RULE_REGISTRY = "ui/icon-registry-missing";

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isParenthesizedExpression(cur) ||
    ts.isTypeAssertionExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function propKeyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function staticString(expr: ts.Expression | undefined): string | undefined {
  if (!expr) return undefined;
  const inner = unwrapExpr(expr);
  if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) return inner.text;
  return undefined;
}

function jsxAttrString(attr: ts.JsxAttribute): string | undefined {
  const init = attr.initializer;
  if (!init) return undefined;
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init)) return staticString(init.expression);
  return undefined;
}

function isIconTag(tag: ts.JsxTagNameExpression): boolean {
  if (ts.isIdentifier(tag)) return tag.text === "Icon";
  if (ts.isPropertyAccessExpression(tag)) return tag.name.text === "Icon";
  return false;
}

function isIgnoredFile(rel: string): boolean {
  if (rel === ICON_REGISTRY_FILE) return true;
  if (!rel.startsWith("plugins/") && !rel.startsWith("apps/")) return true;
  if (rel.includes("/__tests__/") || rel.includes("/fixtures/")) return true;
  if (rel.endsWith("/styles.ts")) return true;
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel);
}

function collectObjectKeys(init: ts.Expression, icons: Set<string>): void {
  const unwrapped = unwrapExpr(init);
  if (!ts.isObjectLiteralExpression(unwrapped)) return;
  for (const prop of unwrapped.properties) {
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
    const key = propKeyName(prop.name);
    if (key) icons.add(key);
  }
}

function isIconsDeclaration(node: ts.Node): node is ts.VariableDeclaration & { initializer: ts.Expression } {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.name.text === "ICONS" &&
    node.initializer !== undefined
  );
}

export function readRegisteredIcons(root: string): Set<string> | null {
  const full = path.join(root, ICON_REGISTRY_FILE);
  if (!fs.existsSync(full)) return null;
  const sf = parseTs(root, ICON_REGISTRY_FILE);
  const icons = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (isIconsDeclaration(node)) {
      collectObjectKeys(node.initializer, icons);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return icons.size > 0 ? icons : null;
}

function checkFile(root: string, rel: string, icons: ReadonlySet<string>, out: Violation[]): void {
  const sf = parseTs(root, rel);
  const report = (name: string, node: ts.Node): void => {
    if (!name || icons.has(name)) return;
    add(
      out,
      RULE_UNKNOWN,
      rel,
      lineOf(sf, node.getStart(sf)),
      `Icon "${name}" is not registered in ${ICON_REGISTRY_FILE}`,
    );
  };
  const checkJsxAttrs = (tag: ts.JsxTagNameExpression, attrs: ts.JsxAttributes): void => {
    const iconEl = isIconTag(tag);
    for (const attr of attrs.properties) {
      if (!ts.isJsxAttribute(attr)) continue;
      const attrName = ts.isIdentifier(attr.name) ? attr.name.text : undefined;
      if (attrName === "icon" || (iconEl && attrName === "name")) {
        const value = jsxAttrString(attr);
        if (value !== undefined) report(value, attr);
      }
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && propKeyName(node.name) === "icon") {
      const value = staticString(node.initializer);
      if (value !== undefined) report(value, node);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      checkJsxAttrs(node.tagName, node.attributes);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function runUiIcons(root: string): Violation[] {
  const out: Violation[] = [];
  const icons = readRegisteredIcons(root);
  if (!icons) {
    add(out, RULE_REGISTRY, ICON_REGISTRY_FILE, 1, `Missing or empty ICONS registry in ${ICON_REGISTRY_FILE}`);
    return out;
  }
  for (const rel of walkFiles(root, STRICT_EXTS)) {
    if (isIgnoredFile(rel)) continue;
    checkFile(root, rel, icons, out);
  }
  return out;
}
