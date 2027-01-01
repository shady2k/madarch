import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";
import { checkFormActionsTree, scanFormActionsFile } from "./ui-form-actions.ts";
import { isWebOrContractFile, scanWebOrContractFile } from "./ui-web-coupling.ts";

const RAW_CONTROL_TAGS = new Set(
  "button input select option optgroup textarea label form details summary dialog progress meter".split(" "),
);

const TABLE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col"]);

const DRAWING_TAGS = new Set(
  "svg canvas g defs marker mask clipPath pattern linearGradient radialGradient stop path rect circle ellipse line polyline polygon use symbol".split(
    " ",
  ),
);

const DOM_FACTORIES = new Set(["createElement", "createElementNS"]);
const DOM_HTML_SINKS = new Set(["innerHTML", "outerHTML", "insertAdjacentHTML"]);
const RAW_COLOR_RE =
  /(?:^|[\s:'"`[(])(?:#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\()|\b(?:bg|text|border|ring|fill|stroke)-\[#/;
const CONTRACT_STORAGE = new Set(["localStorage", "sessionStorage", "indexedDB"]);
const CONTRACT_DOM = new Set(["document", "window", "navigator"]);

function isUiPluginFile(rel: string): boolean {
  if (!/^plugins\/(ui|view|page|nav)\//.test(rel)) return false;
  if (/^plugins\/ui\/theme-/.test(rel)) return false;
  return S.CODE_EXTS.has(path.extname(rel));
}

const OWNED_CONTROL_TAGS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
  ["plugins/ui/disclosure/", new Set(["details", "summary"])],
  ["plugins/ui/button/", new Set(["button"])],
  ["plugins/ui/input/", new Set(["input"])],
  ["plugins/ui/textarea/", new Set(["textarea"])],
  ["plugins/ui/form/", new Set(["form", "label"])],
];

function isOwnedControl(file: string, name: string): boolean {
  return OWNED_CONTROL_TAGS.some(([prefix, tags]) => file.startsWith(prefix) && tags.has(name));
}

function checkJsxTag(tag: ts.JsxTagNameExpression, file: string, sf: ts.SourceFile, out: Violation[]): void {
  if (!ts.isIdentifier(tag)) return;
  const name = tag.text;
  const line = S.lineOf(sf, tag.getStart(sf));
  if (DRAWING_TAGS.has(name)) {
    S.add(out, "ui-arch/drawing-element", file, line, `<${name}> forbidden in UI plugins; use renderer`);
    return;
  }
  const allowTable = file.startsWith("plugins/ui/table/");
  if ((RAW_CONTROL_TAGS.has(name) && !isOwnedControl(file, name)) || (!allowTable && TABLE_TAGS.has(name))) {
    S.add(
      out,
      "ui-arch/raw-ui-element",
      file,
      line,
      `<${name}> forbidden; use a UI plugin through @madarch/contract-ui`,
    );
  }
}

const ALLOWED_DOM_FACTORIES: ReadonlyArray<{
  readonly file: string;
  readonly scope: string;
  readonly tag: string;
}> = [
  // Browser utility: hidden textarea fallback for Clipboard API copy on plain HTTP.
  { file: "plugins/ui/diagram-frame/src/controls.tsx", scope: "copyWithFallback", tag: "textarea" },
  // Browser utility: temporary anchor click to download a serialized SVG Blob.
  { file: "plugins/ui/diagram-frame/src/controls.tsx", scope: "downloadDiagramSvg", tag: "a" },
];

function isInsideFunction(node: ts.Node, name: string): boolean {
  let cur: ts.Node = node.parent;
  while (!ts.isSourceFile(cur)) {
    if (ts.isFunctionDeclaration(cur) && cur.name?.text === name) return true;
    cur = cur.parent;
  }
  return false;
}

function isAllowedDomFactory(node: ts.CallExpression, file: string, prop: string): boolean {
  if (prop !== "createElement" || node.arguments.length !== 1) return false;
  const arg = node.arguments[0];
  if (!arg || !ts.isStringLiteral(arg)) return false;
  return ALLOWED_DOM_FACTORIES.some(
    (entry) => entry.file === file && entry.tag === arg.text && isInsideFunction(node, entry.scope),
  );
}

function isAllowedInspectorStyle(attr: ts.JsxAttribute, file: string): boolean {
  if (file !== "plugins/ui/collection-view/src/browser.tsx" || !isInsideFunction(attr, "InspectorOverlay"))
    return false;
  if (!attr.initializer || !ts.isJsxExpression(attr.initializer) || !attr.initializer.expression) return false;
  return ts.isIdentifier(attr.initializer.expression) && attr.initializer.expression.text === "style";
}

function isAllowedColumnWidthStyle(attr: ts.JsxAttribute, file: string, sf: ts.SourceFile): boolean {
  if (file !== "plugins/ui/table/src/browser.tsx") return false;
  const tag = attr.parent.parent;
  if (!ts.isJsxSelfClosingElement(tag) || !ts.isIdentifier(tag.tagName) || tag.tagName.text !== "col") return false;
  const expr = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
  return expr !== undefined && expr.getText(sf).includes("columnWidths");
}

function isAllowedInlineStyle(attr: ts.JsxAttribute, file: string, sf: ts.SourceFile): boolean {
  return isAllowedInspectorStyle(attr, file) || isAllowedColumnWidthStyle(attr, file, sf);
}

function checkJsxAttr(attr: ts.JsxAttribute, file: string, sf: ts.SourceFile, out: Violation[]): void {
  const name = ts.isIdentifier(attr.name) ? attr.name.text : "";
  const line = S.lineOf(sf, attr.getStart(sf));
  if (name === "style") {
    if (!isAllowedInlineStyle(attr, file, sf)) {
      S.add(out, "ui-arch/inline-style", file, line, "inline style forbidden; use theme tokens");
    }
    return;
  }
  if (name !== "className" || !attr.initializer) return;
  if (RAW_COLOR_RE.test(attr.initializer.getText(sf))) {
    S.add(out, "ui-arch/raw-color", file, line, "hardcoded color forbidden; use theme tokens");
  }
}

function isForbiddenDomFactory(node: ts.CallExpression, file: string, prop: string, target: string): boolean {
  return target === "document" && DOM_FACTORIES.has(prop) && !isAllowedDomFactory(node, file, prop);
}

function checkDomCall(node: ts.Node, file: string, sf: ts.SourceFile, out: Violation[]): void {
  const line = S.lineOf(sf, node.getStart(sf));
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const prop = node.expression.name.text;
    const target = node.expression.expression.getText(sf);
    if (isForbiddenDomFactory(node, file, prop, target)) {
      S.add(out, "ui-arch/no-dom-render", file, line, `document.${prop}() forbidden; use React JSX`);
    }
    if (prop === "insertAdjacentHTML") {
      S.add(out, "ui-arch/no-dom-render", file, line, "insertAdjacentHTML forbidden; use React JSX");
    }
    return;
  }
  if (ts.isPropertyAccessExpression(node) && DOM_HTML_SINKS.has(node.name.text)) {
    S.add(out, "ui-arch/no-dom-render", file, line, `${node.name.text} forbidden; use React JSX`);
  }
}

const GLOBAL_RECEIVERS = new Set(["globalThis", "self", "window"]);
function isGlobalReceiver(node: ts.Expression): boolean {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
    node = node.expression;
  return ts.isIdentifier(node) && GLOBAL_RECEIVERS.has(node.text);
}
function isIgnoredIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return !isGlobalReceiver(parent.expression);
  const named = ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isBindingElement(parent);
  if (named && (parent as { propertyName?: ts.Node }).propertyName === node) return true;
  return (parent as { name?: ts.Node }).name === node;
}
function checkContractName(sf: ts.SourceFile, file: string, pos: number, name: string, out: Violation[]): void {
  const line = S.lineOf(sf, pos);
  if (CONTRACT_STORAGE.has(name)) {
    S.add(out, "ui-arch/contract-storage", file, line, `packages/contracts must not use ${name}`);
  } else if (CONTRACT_DOM.has(name)) {
    S.add(out, "ui-arch/contract-dom", file, line, `packages/contracts must not use ${name}`);
  }
}
function checkElementAccess(sf: ts.SourceFile, file: string, node: ts.ElementAccessExpression, out: Violation[]): void {
  if (isGlobalReceiver(node.expression) && ts.isStringLiteralLike(node.argumentExpression)) {
    checkContractName(sf, file, node.getStart(sf), node.argumentExpression.text, out);
  }
}
function isReflectGet(callee: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "get") return false;
  return ts.isIdentifier(callee.expression) && callee.expression.text === "Reflect";
}
function checkReflectGet(sf: ts.SourceFile, file: string, node: ts.CallExpression, out: Violation[]): void {
  if (!isReflectGet(node.expression)) return;
  const [target, key] = node.arguments;
  if (!target || !key || !isGlobalReceiver(target) || !ts.isStringLiteralLike(key)) return;
  checkContractName(sf, file, node.getStart(sf), key.text, out);
}
function checkContractNode(sf: ts.SourceFile, file: string, node: ts.Node, out: Violation[]): void {
  if (ts.isIdentifier(node)) {
    if (!isIgnoredIdentifier(node)) checkContractName(sf, file, node.getStart(sf), node.text, out);
  } else if (ts.isElementAccessExpression(node)) {
    checkElementAccess(sf, file, node, out);
  } else if (ts.isCallExpression(node)) {
    checkReflectGet(sf, file, node, out);
  }
}
function scanContractIo(root: string, file: string, out: Violation[]): void {
  const sf = S.parseTs(root, file);
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    checkContractNode(sf, file, node, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  checkFormActionsTree(sf, file, out);
}
function scanUiFile(root: string, file: string, out: Violation[]): void {
  const sf = S.parseTs(root, file);
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) checkJsxTag(node.tagName, file, sf, out);
    else if (ts.isJsxAttribute(node)) checkJsxAttr(node, file, sf, out);
    else checkDomCall(node, file, sf, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  checkFormActionsTree(sf, file, out);
}

export function runUiArchitecture(root: string): Violation[] {
  const out: Violation[] = [];
  const domAdapter = "packages/contracts/ui/src/dom.ts";
  if (fs.existsSync(path.join(root, domAdapter))) {
    S.add(out, "ui-arch/no-dom-adapter", domAdapter, 1, "dom.ts adapter must be removed");
  }
  for (const file of S.walkFiles(root)) {
    if (isUiPluginFile(file)) scanUiFile(root, file, out);
    else if (/^plugins\/.+\.tsx$/.test(file)) scanFormActionsFile(root, file, out);
    if (isWebOrContractFile(file)) scanWebOrContractFile(root, file, out);
    if (file.startsWith("packages/contracts/") && S.CODE_EXTS.has(path.extname(file))) scanContractIo(root, file, out);
  }
  return out;
}
