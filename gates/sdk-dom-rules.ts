import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import type { SdkProgram } from "./sdk-contracts.ts";
import { collectOwnRoots, isConfirmedOwnRoot } from "./sdk-dom-roots.ts";
import {
  checkStylesheet,
  decodeTailwindSelector,
  extractArbitraryVariants,
  inspectSelectorClasses,
} from "./sdk-selector.ts";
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

function ownRootHook(file: string): string | undefined {
  const parts = file.split("/");
  if (parts.length < 3 || parts[0] !== "plugins") return undefined;
  return ROOT_HOOKS[parts.slice(0, 3).join("/")] ?? (parts[1] === "ui" && parts[2] ? `ui-${parts[2]}` : undefined);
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

function selectorText(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((s) => `x${s.literal.text}`)].join("");
  }
  return undefined;
}

function reportSelectorIssues(
  raw: string,
  file: string,
  line: number,
  ownHook: string | undefined,
  out: Violation[],
): boolean {
  const res = inspectSelectorClasses(raw, ownHook);
  if (res.parseError) add(out, "sdk/no-foreign-dom-query", file, line, `invalid selector: ${res.parseError}`);
  for (const cls of res.foreign) {
    add(out, "sdk/no-foreign-dom-query", file, line, `selector .${cls} targets DOM outside plugin root hook`);
  }
  if (res.globals.length > 0) add(out, "sdk/no-foreign-dom-query", file, line, "selector escapes scope with :global");
  return res.foreign.length > 0 || res.globals.length > 0 || Boolean(res.parseError);
}

function checkDomCall(
  node: ts.CallExpression,
  sf: ts.SourceFile,
  file: string,
  ownHook: string | undefined,
  sdk: SdkProgram,
  ownRefs: ReadonlySet<ts.Symbol>,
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
  const raw = selectorText(node.arguments[0]);
  if (raw !== undefined && reportSelectorIssues(raw, file, line, ownHook, out)) return;
  if (!isConfirmedOwnRoot(node.expression.expression, sdk.checker, ownRefs)) {
    add(out, "sdk/no-foreign-dom-query", file, line, `receiver of .${method}() is not a confirmed plugin root`);
  }
}

function insideSdkComponentJsx(node: ts.Node, compVars: ReadonlySet<ts.Symbol>, checker: ts.TypeChecker): boolean {
  for (let cur: ts.Node = node.parent; !ts.isSourceFile(cur) && !ts.isFunctionLike(cur); cur = cur.parent) {
    if ((ts.isJsxOpeningElement(cur) || ts.isJsxSelfClosingElement(cur)) && ts.isIdentifier(cur.tagName)) {
      const sym = checker.getSymbolAtLocation(cur.tagName);
      return Boolean(sym && compVars.has(sym));
    }
  }
  return false;
}

function checkArbitrary(
  text: string,
  node: ts.Node,
  sf: ts.SourceFile,
  file: string,
  ownHook: string | undefined,
  compVars: ReadonlySet<ts.Symbol>,
  checker: ts.TypeChecker,
  out: Violation[],
): void {
  const line = lineOf(sf, node.getStart(sf));
  const surface = file.startsWith("plugins/view/") || file.startsWith("plugins/nav/");
  for (const raw of extractArbitraryVariants(text)) {
    const res = inspectSelectorClasses(decodeTailwindSelector(raw), ownHook);
    if (res.parseError) add(out, "sdk/no-foreign-css-selector", file, line, `invalid selector [${raw}]`);
    else if (res.foreign.length > 0) {
      add(out, "sdk/no-foreign-css-selector", file, line, `foreign class .${res.foreign.join(", .")}`);
    } else if (res.globals.length > 0 || surface || insideSdkComponentJsx(node, compVars, checker)) {
      add(out, "sdk/no-foreign-css-selector", file, line, `selector [${raw}] targets DOM outside plugin root`);
    }
  }
}

export function checkSdkDom(sf: ts.SourceFile, file: string, sdk: SdkProgram, out: Violation[]): void {
  const ownHook = ownRootHook(file);
  const { ownRefs, compVars } = collectOwnRoots(sf, sdk);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) checkDomCall(node, sf, file, ownHook, sdk, ownRefs, out);
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      checkArbitrary(node.text, node, sf, file, ownHook, compVars, sdk.checker, out);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function checkPluginCssFile(root: string, file: string, out: Violation[]): void {
  const raw = fs.readFileSync(path.join(root, file), "utf8");
  for (const issue of checkStylesheet(raw, file, ownRootHook(file))) {
    add(out, "sdk/no-foreign-css-selector", file, issue.line, issue.message);
  }
}
