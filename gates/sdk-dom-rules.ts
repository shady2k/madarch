import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { ROOT_HOOKS } from "./ui-kit-css.ts";

const GLOBAL_DOM_METHODS = new Set([
  "querySelector",
  "querySelectorAll",
  "getElementById",
  "getElementsByClassName",
  "getElementsByTagName",
  "getElementsByName",
]);
const ELEMENT_QUERY_METHODS = new Set(["querySelector", "querySelectorAll", "closest", "matches"]);
const GLOBAL_ROOTS = new Set(["window", "globalThis", "self"]);
const ARBITRARY_VARIANT_RE = /\[&([^\]\s]+)\]/g;
const CLASS_TOKEN_RE = /\.([a-zA-Z_][\w-]*)/g;

function ownRootHook(file: string): string | undefined {
  const parts = file.split("/");
  if (parts.length < 3 || parts[0] !== "plugins") return undefined;
  const owner = parts.slice(0, 3).join("/");
  if (ROOT_HOOKS[owner]) return ROOT_HOOKS[owner];
  if (parts[1] === "ui" && parts[2]) return `ui-${parts[2]}`;
  return undefined;
}

function isDocumentExpr(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return expr.text === "document";
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    GLOBAL_ROOTS.has(expr.expression.text) &&
    expr.name.text === "document"
  );
}

function literalText(node: ts.Expression | undefined): string[] {
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
  }
  return [];
}

function foreignClasses(selector: string, ownHook: string | undefined): string[] {
  const found: string[] = [];
  for (const match of selector.matchAll(CLASS_TOKEN_RE)) {
    const cls = match[1];
    if (cls && cls !== ownHook) found.push(cls);
  }
  return found;
}

function checkDomCall(
  node: ts.CallExpression,
  sf: ts.SourceFile,
  file: string,
  ownHook: string | undefined,
  out: Violation[],
): void {
  if (!ts.isPropertyAccessExpression(node.expression)) return;
  const method = node.expression.name.text;
  const line = lineOf(sf, node.getStart(sf));
  if (isDocumentExpr(node.expression.expression) && GLOBAL_DOM_METHODS.has(method)) {
    add(out, "sdk/no-foreign-dom-query", file, line, `global document.${method}() crosses plugin DOM boundary`);
    return;
  }
  if (!ELEMENT_QUERY_METHODS.has(method)) return;
  for (const sel of literalText(node.arguments[0])) {
    for (const cls of foreignClasses(sel, ownHook)) {
      add(out, "sdk/no-foreign-dom-query", file, line, `selector .${cls} targets DOM outside plugin root hook`);
    }
  }
}

function isSurfacePlugin(file: string): boolean {
  return file.startsWith("plugins/view/") || file.startsWith("plugins/nav/");
}

function collectComponentVars(sf: ts.SourceFile): Set<string> {
  const vars = new Set<string>();
  const walk = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "component" &&
      ts.isVariableDeclaration(node.parent) &&
      ts.isIdentifier(node.parent.name)
    ) {
      vars.add(node.parent.name.text);
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return vars;
}

function insideComponentJsx(node: ts.Node, compVars: ReadonlySet<string>): boolean {
  let cur: ts.Node = node.parent;
  while (!ts.isSourceFile(cur) && !ts.isFunctionLike(cur)) {
    if ((ts.isJsxOpeningElement(cur) || ts.isJsxSelfClosingElement(cur)) && ts.isIdentifier(cur.tagName)) {
      return compVars.has(cur.tagName.text);
    }
    cur = cur.parent;
  }
  return false;
}

function checkArbitrarySelectors(
  text: string,
  node: ts.Node,
  sf: ts.SourceFile,
  file: string,
  ownHook: string | undefined,
  compVars: ReadonlySet<string>,
  out: Violation[],
): void {
  for (const match of text.matchAll(ARBITRARY_VARIANT_RE)) {
    const inner = match[1] ?? "";
    const foreign = foreignClasses(inner, ownHook);
    const line = lineOf(sf, node.getStart(sf));
    if (foreign.length > 0) {
      add(
        out,
        "sdk/no-foreign-css-selector",
        file,
        line,
        `arbitrary selector [&${inner}] targets foreign class .${foreign.join(", .")}`,
      );
      continue;
    }
    if (isSurfacePlugin(file) || insideComponentJsx(node, compVars)) {
      add(
        out,
        "sdk/no-foreign-css-selector",
        file,
        line,
        `arbitrary selector [&${inner}] targets internal DOM structure outside plugin root`,
      );
    }
  }
}

export function checkSdkDom(sf: ts.SourceFile, file: string, out: Violation[]): void {
  const ownHook = ownRootHook(file);
  const compVars = collectComponentVars(sf);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) checkDomCall(node, sf, file, ownHook, out);
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      checkArbitrarySelectors(node.text, node, sf, file, ownHook, compVars, out);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function checkPluginCssFile(root: string, file: string, out: Violation[]): void {
  const ownHook = ownRootHook(file);
  const raw = fs.readFileSync(path.join(root, file), "utf8");
  const clean = raw.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "");
  for (const match of clean.matchAll(/([^{};]+)\{/g)) {
    const selector = (match[1] ?? "").trim();
    const foreign = foreignClasses(selector, ownHook);
    if (foreign.length === 0) continue;
    const line = raw.slice(0, match.index).split("\n").length;
    add(out, "sdk/no-foreign-css-selector", file, line, `CSS selector targets foreign class .${foreign.join(", .")}`);
  }
}
