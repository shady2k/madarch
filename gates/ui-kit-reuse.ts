import path from "node:path";
import ts from "typescript";
import { add, CODE_EXTS, lineOf, walkFiles, type Violation } from "./scan.ts";
import { isDeadClass, themeClasses } from "./ui-kit-css.ts";
import { isRegistrySource, UiKitRegistry } from "./ui-kit-registry.ts";
import { isChoiceMenu, jsxAttribute, staticStrings } from "./ui-static-values.ts";

const SURFACE = /^plugins\/(?:view|nav)\//;
const UI_PLUGIN = /^plugins\/ui\/(?!theme-)[^/]+\//;
const CARD_TAGS = new Set(["section", "div", "article"]);
const SPACE_BUTTON = /\b(?:space|spaces|selectedSpace|setSelectedSpace|spaceOptions)\b/i;
const CARD_MARKER = /^record-section$|--radius-card\b|--surface-card\b|shadow-\[var\(--shadow-low\)\]/;

function cardClasses(classes: readonly string[]): boolean {
  if (classes.some((name) => CARD_MARKER.test(name))) return true;
  return ["rounded", "border", "bg-"].every((prefix) => classes.some((name) => name.startsWith(prefix)));
}

function widget(node: ts.JsxOpeningLikeElement, tag: string, classes: readonly string[], checker: ts.TypeChecker) {
  const attr = (name: string) => staticStrings(jsxAttribute(node, name)?.initializer, checker);
  if (tag === "nav" && attr("aria-label").some((label) => /bread/i.test(label))) return "ui.breadcrumb";
  if (attr("role").some((role) => /\btablist\b/.test(role))) return "ui.tabs";
  if (tag === "aside" && classes.some((name) => /sidebar/i.test(name))) return "the navigation slot";
  if (spaceMenu(node, checker)) return "ui.space-switcher";
  if (classes.includes("record-section")) return "ui.card";
  return undefined;
}

function spaceMenu(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): boolean {
  if (!node.getSourceFile().fileName.includes("/plugins/nav/") || !isChoiceMenu(node.tagName, checker)) return false;
  const labels = staticStrings(jsxAttribute(node, "label")?.initializer, checker);
  return SPACE_BUTTON.test(node.attributes.getText()) || labels.some((label) => SPACE_BUTTON.test(label));
}

function checkSurface(
  node: ts.JsxOpeningLikeElement,
  file: string,
  checker: ts.TypeChecker,
  css: ReadonlySet<string>,
  out: Violation[],
): void {
  const className = jsxAttribute(node, "className");
  const classes = staticStrings(className?.initializer, checker).flatMap((value) => value.split(/\s+/));
  const tag = node.tagName.getText();
  const line = lineOf(node.getSourceFile(), node.getStart());
  if (CARD_TAGS.has(tag) && cardClasses(classes)) {
    add(out, "ui-arch/no-handrolled-card", file, line, "mount ui.card for card surfaces");
  }
  const substitute = widget(node, tag, classes, checker);
  if (substitute) add(out, "ui-arch/no-handrolled-widget", file, line, `use ${substitute}`);
  for (const name of new Set(classes)) {
    if (isDeadClass(name, file, css))
      add(out, "ui-arch/no-dead-css-class", file, line, `.${name} has no theme selector`);
  }
}

function checkUiPlugin(
  node: ts.JsxOpeningLikeElement,
  file: string,
  checker: ts.TypeChecker,
  registry: UiKitRegistry,
  out: Violation[],
): void {
  const className = jsxAttribute(node, "className");
  const classes = staticStrings(className?.initializer, checker).flatMap((value) => value.split(/\s+/));
  const tag = node.tagName.getText();
  const substitute = widget(node, tag, classes, checker);
  if (substitute && !registry.owns(file, substitute)) {
    add(out, "ui-arch/no-handrolled-widget", file, lineOf(node.getSourceFile(), node.getStart()), `use ${substitute}`);
  }
}

function collectSources(
  parsed: readonly { file: string; source: ts.SourceFile }[],
  registry: UiKitRegistry,
  checker: ts.TypeChecker,
): void {
  for (const { file, source } of parsed) {
    const collect = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) registry.collect(node, file, checker);
      else if (ts.isCallExpression(node)) registry.collectCall(node, file, checker);
      ts.forEachChild(node, collect);
    };
    collect(source);
  }
}

export function runUiKitReuse(root: string): Violation[] {
  const files = walkFiles(root, new Set([...CODE_EXTS, ".css"]));
  const sources = files.filter((file) => CODE_EXTS.has(path.extname(file)) && isRegistrySource(file));
  const program = ts.createProgram(
    sources.map((file) => path.resolve(root, file)),
    { jsx: ts.JsxEmit.Preserve, allowJs: true, noResolve: true, noLib: true, types: [] },
  );
  const checker = program.getTypeChecker();
  const css = themeClasses(root, files);
  const registry = new UiKitRegistry();
  const out: Violation[] = [];
  const parsed = sources.flatMap((file) => {
    const source = program.getSourceFile(path.resolve(root, file));
    return source ? [{ file, source }] : [];
  });
  collectSources(parsed, registry, checker);
  for (const { file, source } of parsed) {
    const visit = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (SURFACE.test(file)) checkSurface(node, file, checker, css, out);
        else if (UI_PLUGIN.test(file)) checkUiPlugin(node, file, checker, registry, out);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  registry.check(out);
  return out;
}
