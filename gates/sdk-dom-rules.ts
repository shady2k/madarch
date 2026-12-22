import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import type { SdkProgram } from "./sdk-contracts.ts";
import { collectPackageRoots, isClosestBounded, isConfirmedOwnRoot, type PackageRoots } from "./sdk-dom-roots.ts";
import { checkStylesheet, inspectSelectorClasses } from "./sdk-selector.ts";
import { checkArbitraryVariant, extractArbitraryVariants, ownRootHook, variantIssue } from "./sdk-tailwind-selector.ts";
import { resolveIds } from "./ui-contributions.ts";

const GLOBAL_DOM_METHODS = new Set(
  "querySelector,querySelectorAll,getElementById,getElementsByClassName,getElementsByTagName,getElementsByName".split(
    ",",
  ),
);
const ELEMENT_QUERY_METHODS = new Set(["querySelector", "querySelectorAll", "closest", "matches"]);
const GLOBAL_ROOTS = new Set(["window", "globalThis", "self"]);
const packageCache = new WeakMap<SdkProgram, Map<string, PackageRoots>>();

function getPackageRoots(file: string, sdk: SdkProgram): PackageRoots {
  const pkgDir = `${file.split("/").slice(0, 3).join("/")}/`;
  let byPkg = packageCache.get(sdk);
  if (!byPkg) {
    byPkg = new Map<string, PackageRoots>();
    packageCache.set(sdk, byPkg);
  }
  let built = byPkg.get(pkgDir);
  if (!built) {
    built = collectPackageRoots(pkgDir, sdk);
    byPkg.set(pkgDir, built);
  }
  return built;
}

function memberAccessInfo(expr: ts.Expression, checker: ts.TypeChecker) {
  if (ts.isPropertyAccessExpression(expr)) return { receiver: expr.expression, names: [expr.name.text] };
  if (ts.isElementAccessExpression(expr)) {
    return { receiver: expr.expression, names: resolveIds(expr.argumentExpression, checker) };
  }
  return undefined;
}

function isDocumentExpr(expr: ts.Expression, checker: ts.TypeChecker): boolean {
  if (ts.isIdentifier(expr)) return expr.text === "document";
  const info = memberAccessInfo(expr, checker);
  return Boolean(
    info?.names.includes("document") && ts.isIdentifier(info.receiver) && GLOBAL_ROOTS.has(info.receiver.text),
  );
}

const selectorText = (node: ts.Expression | undefined): string | undefined =>
  !node
    ? undefined
    : ts.isStringLiteralLike(node)
      ? node.text
      : ts.isTemplateExpression(node)
        ? [node.head.text, ...node.templateSpans.map((s) => `x${s.literal.text}`)].join("")
        : undefined;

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
  if (res.globals.length > 0) {
    add(out, "sdk/no-foreign-dom-query", file, line, `selector escapes scope with ${res.globals.join(", ")}`);
  }
  return res.foreign.length > 0 || res.globals.length > 0 || Boolean(res.parseError);
}

function checkElementQuery(
  node: ts.CallExpression,
  elMethod: string,
  receiver: ts.Expression,
  file: string,
  line: number,
  ownHook: string | undefined,
  sdk: SdkProgram,
  roots: PackageRoots,
  out: Violation[],
): void {
  const raw = selectorText(node.arguments[0]);
  if (raw !== undefined && reportSelectorIssues(raw, file, line, ownHook, out)) return;
  if (!isConfirmedOwnRoot(receiver, sdk.checker, roots)) {
    add(out, "sdk/no-foreign-dom-query", file, line, `receiver of .${elMethod}() is not a confirmed plugin root`);
    return;
  }
  const namesOf = (expr: ts.Expression) => memberAccessInfo(expr, sdk.checker);
  if (elMethod === "closest" && !isClosestBounded(node, sdk.checker, roots, namesOf)) {
    add(out, "sdk/no-foreign-dom-query", file, line, ".closest() can walk outside plugin root without contains check");
  }
}

function checkDomCall(
  node: ts.CallExpression,
  sf: ts.SourceFile,
  file: string,
  ownHook: string | undefined,
  sdk: SdkProgram,
  roots: PackageRoots,
  out: Violation[],
): void {
  const info = memberAccessInfo(node.expression, sdk.checker);
  if (!info) return;
  const line = lineOf(sf, node.getStart(sf));
  const globalMethod = info.names.find((m) => GLOBAL_DOM_METHODS.has(m));
  if (isDocumentExpr(info.receiver, sdk.checker) && globalMethod) {
    add(out, "sdk/no-foreign-dom-query", file, line, `global document.${globalMethod}() crosses plugin DOM boundary`);
    return;
  }
  const elMethod = info.names.find((m) => ELEMENT_QUERY_METHODS.has(m));
  if (elMethod) checkElementQuery(node, elMethod, info.receiver, file, line, ownHook, sdk, roots, out);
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
  const escapesScope =
    file.startsWith("plugins/view/") ||
    file.startsWith("plugins/nav/") ||
    insideSdkComponentJsx(node, compVars, checker);
  for (const variant of extractArbitraryVariants(text)) {
    const msg = variantIssue(checkArbitraryVariant(variant, ownHook), variant.raw, escapesScope);
    if (msg) add(out, "sdk/no-foreign-css-selector", file, line, msg);
  }
}

function isStringLike(node: ts.Node): node is ts.StringLiteralLike | ts.TemplateLiteralToken {
  return (
    ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
  );
}

export function checkSdkDom(sf: ts.SourceFile, file: string, sdk: SdkProgram, out: Violation[]): void {
  const [ownHook, roots] = [ownRootHook(file), getPackageRoots(file, sdk)];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) checkDomCall(node, sf, file, ownHook, sdk, roots, out);
    if (isStringLike(node)) checkArbitrary(node.text, node, sf, file, ownHook, roots.compVars, sdk.checker, out);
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
