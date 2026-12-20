import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const LEGACY_SLOTS = new Set(["home", "navigation", "tabs", "collection", "object", "relations", "onboarding"]);
const WEB_DOM_MOUNT_ALLOWLIST = new Set([
  "plugins/interface/web/src/dom-host.ts",
  "plugins/interface/web/src/react-mount.tsx",
]);
const DOM_FACTORIES = new Set(["createElement", "createElementNS"]);
const DOM_HTML_SINKS = new Set(["innerHTML", "outerHTML", "insertAdjacentHTML"]);
const WEB_FORBIDDEN_STRINGS = new Set([
  "ui.tabs",
  "workspace-tabs",
  "#tabs",
  "#operations",
  "#plugins",
  "Operations",
  "Plugins",
  "onboarding",
  "workspace.current",
  "workspace.create",
  "workspace.open",
  "workspace.list",
  "marketplace.list",
  "template.state",
  "view.home",
  "view.onboarding",
  "view.collection",
  "view.object",
  "view.relations",
  "nav.sidebar",
]);
const WEB_FORBIDDEN_TEMPLATE_RE =
  /\bid\s*=\s*["']tabs["']|href\s*=\s*["']#(operations|plugins)["']|\bworkspace\.current\b|\bui\.tabs\b|\bworkspace-tabs\b/;
const WEB_FORBIDDEN_IDENTIFIERS = new Set(["mountWorkspaceTabs", "maybeRenderOnboarding"]);

export function isWebOrContractFile(rel: string): boolean {
  if (!/^(plugins\/interface\/web\/src|packages\/contracts\/ui\/src)\//.test(rel)) return false;
  return S.CODE_EXTS.has(path.extname(rel));
}

function checkStringLiteral(node: ts.Node, file: string, line: number, out: Violation[]): boolean {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return false;
  if (WEB_FORBIDDEN_STRINGS.has(node.text) || WEB_FORBIDDEN_TEMPLATE_RE.test(node.text)) {
    S.add(out, "ui-arch/web-ui-coupling", file, line, `hardcoded UI coupling "${node.text}" forbidden in web`);
  }
  return true;
}

function checkTemplatePart(node: ts.Node, file: string, line: number, out: Violation[]): boolean {
  if (!ts.isTemplateHead(node) && !ts.isTemplateMiddle(node) && !ts.isTemplateTail(node)) return false;
  if (WEB_FORBIDDEN_TEMPLATE_RE.test(node.text)) {
    S.add(out, "ui-arch/web-ui-coupling", file, line, "hardcoded tabs/tech-menu/scenario forbidden in web template");
  }
  return true;
}

function checkLegacySlotCompare(node: ts.Node, file: string, line: number, out: Violation[]): void {
  if (!ts.isBinaryExpression(node) || !ts.isPropertyAccessExpression(node.left)) return;
  if (node.left.name.text !== "slot" || !ts.isStringLiteral(node.right)) return;
  if (LEGACY_SLOTS.has(node.right.text)) {
    S.add(out, "ui-arch/no-legacy-slot", file, line, `legacy slot "${node.right.text}" forbidden in web`);
  }
}

function checkWebDomCall(
  expr: ts.PropertyAccessExpression,
  file: string,
  sf: ts.SourceFile,
  line: number,
  out: Violation[],
): void {
  const prop = expr.name.text;
  if (prop === "insertAdjacentHTML") {
    S.add(out, "ui-arch/no-dom-render", file, line, "insertAdjacentHTML forbidden in web");
    return;
  }
  if (WEB_DOM_MOUNT_ALLOWLIST.has(file) || !DOM_FACTORIES.has(prop)) return;
  if (expr.expression.getText(sf) === "document") {
    S.add(out, "ui-arch/no-dom-render", file, line, `document.${prop}() forbidden in web; use UI plugins`);
  }
}

function checkWebDom(node: ts.Node, file: string, sf: ts.SourceFile, line: number, out: Violation[]): void {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    checkWebDomCall(node.expression, file, sf, line, out);
    return;
  }
  if (ts.isPropertyAccessExpression(node) && DOM_HTML_SINKS.has(node.name.text)) {
    S.add(out, "ui-arch/no-dom-render", file, line, `${node.name.text} forbidden in web`);
  }
}

function checkWebNode(node: ts.Node, file: string, sf: ts.SourceFile, isWeb: boolean, out: Violation[]): void {
  const line = S.lineOf(sf, node.getStart(sf));
  if (ts.isIdentifier(node)) {
    if (node.text === "LegacySlot") S.add(out, "ui-arch/no-legacy-slot", file, line, "LegacySlot is forbidden");
    if (isWeb && WEB_FORBIDDEN_IDENTIFIERS.has(node.text)) {
      S.add(out, "ui-arch/web-ui-coupling", file, line, `${node.text} forbidden in web shell`);
    }
    return;
  }
  if (!isWeb) return;
  checkWebDom(node, file, sf, line, out);
  if (checkStringLiteral(node, file, line, out) || checkTemplatePart(node, file, line, out)) return;
  checkLegacySlotCompare(node, file, line, out);
}

export function scanWebOrContractFile(root: string, file: string, out: Violation[]): void {
  const sf = S.parseTs(root, file);
  const isWeb = file.startsWith("plugins/interface/web/src/");
  const visit = (node: ts.Node): void => {
    checkWebNode(node, file, sf, isWeb, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
