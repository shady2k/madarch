import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";
import { isWebOrContractFile, scanWebOrContractFile } from "./ui-web-coupling.ts";

const RAW_CONTROL_TAGS = new Set([
  "button",
  "input",
  "select",
  "option",
  "optgroup",
  "textarea",
  "label",
  "form",
  "details",
  "summary",
  "dialog",
  "progress",
  "meter",
]);

const TABLE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col"]);

const DRAWING_TAGS = new Set([
  "svg",
  "canvas",
  "g",
  "defs",
  "marker",
  "mask",
  "clipPath",
  "pattern",
  "linearGradient",
  "radialGradient",
  "stop",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "use",
  "symbol",
]);

const DOM_FACTORIES = new Set(["createElement", "createElementNS"]);
const DOM_HTML_SINKS = new Set(["innerHTML", "outerHTML", "insertAdjacentHTML"]);
const RAW_COLOR_RE =
  /(?:^|[\s:'"`[(])(?:#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\()|\b(?:bg|text|border|ring|fill|stroke)-\[#/;
const CONTRACT_STORAGE = new Set(["localStorage", "sessionStorage", "indexedDB"]);
const CONTRACT_DOM = new Set(["document", "window", "navigator"]);

function isUiPluginFile(rel: string): boolean {
  if (!/^plugins\/(ui|view|nav)\//.test(rel)) return false;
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

function checkJsxAttr(attr: ts.JsxAttribute, file: string, sf: ts.SourceFile, out: Violation[]): void {
  const name = ts.isIdentifier(attr.name) ? attr.name.text : "";
  const line = S.lineOf(sf, attr.getStart(sf));
  if (name === "style") {
    S.add(out, "ui-arch/inline-style", file, line, "inline style forbidden; use theme tokens");
    return;
  }
  if (name !== "className" || !attr.initializer) return;
  if (RAW_COLOR_RE.test(attr.initializer.getText(sf))) {
    S.add(out, "ui-arch/raw-color", file, line, "hardcoded color forbidden; use theme tokens");
  }
}

function checkDomCall(node: ts.Node, file: string, sf: ts.SourceFile, out: Violation[]): void {
  const line = S.lineOf(sf, node.getStart(sf));
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const prop = node.expression.name.text;
    const target = node.expression.expression.getText(sf);
    if (target === "document" && DOM_FACTORIES.has(prop)) {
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

const DECLARATION_KINDS: Array<(node: ts.Node) => boolean> = [
  ts.isVariableDeclaration,
  ts.isParameter,
  ts.isFunctionDeclaration,
  ts.isClassDeclaration,
  ts.isImportSpecifier,
  ts.isExportSpecifier,
  ts.isBindingElement,
  ts.isPropertySignature,
];
function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  return DECLARATION_KINDS.some((match) => match(parent)) && (parent as { name?: ts.Node }).name === node;
}

function scanContractIo(root: string, file: string, out: Violation[]): void {
  const sf = S.parseTs(root, file);
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && !isDeclarationName(node)) {
      const line = S.lineOf(sf, node.getStart(sf));
      if (CONTRACT_STORAGE.has(node.text)) {
        S.add(out, "ui-arch/contract-storage", file, line, `packages/contracts must not use ${node.text}`);
      } else if (CONTRACT_DOM.has(node.text)) {
        S.add(out, "ui-arch/contract-dom", file, line, `packages/contracts must not use ${node.text}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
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
}

export function runUiArchitecture(root: string): Violation[] {
  const out: Violation[] = [];
  const domAdapter = "packages/contracts/ui/src/dom.ts";
  if (fs.existsSync(path.join(root, domAdapter))) {
    S.add(out, "ui-arch/no-dom-adapter", domAdapter, 1, "dom.ts adapter must be removed");
  }
  for (const file of S.walkFiles(root)) {
    if (isUiPluginFile(file)) scanUiFile(root, file, out);
    if (isWebOrContractFile(file)) scanWebOrContractFile(root, file, out);
    if (file.startsWith("packages/contracts/") && S.CODE_EXTS.has(path.extname(file))) scanContractIo(root, file, out);
  }
  return out;
}
