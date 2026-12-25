import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, CODE_EXTS, lineOf, loadTsOptions, walkFiles, type Violation } from "./scan.ts";
import { isDeadClass, themeClasses } from "./ui-kit-css.ts";
import { isRegistrySource, UiKitRegistry } from "./ui-kit-registry.ts";
import { loadUiContractSymbols } from "./ui-registration.ts";
import { jsxAttribute, isChoiceMenu, staticStrings } from "./ui-static-values.ts";
import { checkVisualPrimitives } from "./ui-visual-primitives.ts";

const SURFACE = /^plugins\/(?:page|nav)\//;
const UI_PLUGIN = /^plugins\/ui\/(?!theme-)[^/]+\//;
const CARD_TAGS = new Set(["section", "div", "article"]);
const SPACE_BUTTON = /\b(?:space|spaces|selectedSpace|setSelectedSpace|spaceOptions)\b/i;
const CARD_MARKER = /^record-section$|--radius-card\b|--surface-card\b|shadow-\[var\(--shadow-low\)\]/;
const CONTRACT_FILES = ["packages/contracts/ui/src/index.ts", "packages/contracts/ui/src/contribution.ts"];

const CARD_RESET = /^(?:rounded-none|border-(?:0|none|transparent)|bg-(?:transparent|none))$/;

function cardClasses(classes: readonly string[]): boolean {
  if (classes.some((name) => CARD_MARKER.test(name))) return true;
  const active = classes.filter((name) => !CARD_RESET.test(name));
  return ["rounded", "border", "bg-"].every((prefix) => active.some((name) => name.startsWith(prefix)));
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
  const isCard = CARD_TAGS.has(tag) && cardClasses(classes);
  if (isCard) add(out, "ui-arch/no-handrolled-card", file, line, "mount ui.card for card surfaces");
  else checkVisualPrimitives(node, file, checker, out);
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

function createUiProgram(root: string, sources: readonly string[]): ts.Program {
  const contracts = CONTRACT_FILES.map((rel) => path.resolve(root, rel)).filter((abs) => fs.existsSync(abs));
  const hasNodeContract = fs.existsSync(path.resolve(root, "node_modules/@madarch/contract-ui"));
  const baseOpts = loadTsOptions(root);
  const entry = contracts[0];
  const paths = entry && !hasNodeContract ? { ...baseOpts.paths, "@madarch/contract-ui": [entry] } : baseOpts.paths;
  return ts.createProgram([...sources.map((file) => path.resolve(root, file)), ...contracts], {
    ...baseOpts,
    ...(paths ? { paths } : {}),
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    noEmit: true,
    skipLibCheck: true,
    noLib: true,
    types: [],
  });
}

function checkCollectionMount(node: ts.CallExpression, file: string, checker: ts.TypeChecker, out: Violation[]): void {
  const mount = node.expression;
  const name = ts.isPropertyAccessExpression(mount)
    ? mount.name.text
    : ts.isElementAccessExpression(mount) && ts.isStringLiteralLike(mount.argumentExpression)
      ? mount.argumentExpression.text
      : "";
  if (name !== "component") return;
  const id = staticStrings(node.arguments[0], checker).find((id) => id === "ui.table" || id === "ui.log-viewer");
  if (id)
    add(
      out,
      "ui-arch/page-collection-view",
      file,
      lineOf(node.getSourceFile(), node.getStart()),
      `Mount ui.collection-view instead of ${id} for page data collections`,
    );
}

export function runUiKitReuse(root: string): Violation[] {
  const allFiles = walkFiles(root);
  const files = allFiles.filter((file) => CODE_EXTS.has(path.extname(file)) || path.extname(file) === ".css");
  const sources = files.filter((file) => CODE_EXTS.has(path.extname(file)) && isRegistrySource(file));
  const program = createUiProgram(root, sources);
  const checker = program.getTypeChecker();
  const syms = loadUiContractSymbols(program, root);
  const css = themeClasses(root, files);
  const registry = new UiKitRegistry();
  const out: Violation[] = [];
  const parsed = sources.flatMap((file) => {
    const source = program.getSourceFile(path.resolve(root, file));
    return source ? [{ file, source }] : [];
  });
  for (const { file, source } of parsed) registry.collectSource(source, file, checker, syms);
  for (const { file, source } of parsed) {
    if (!SURFACE.test(file) && !UI_PLUGIN.test(file)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (SURFACE.test(file)) checkSurface(node, file, checker, css, out);
        else checkUiPlugin(node, file, checker, registry, out);
      }
      if (file.startsWith("plugins/page/") && ts.isCallExpression(node)) checkCollectionMount(node, file, checker, out);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  registry.check(out, root, allFiles);
  return out;
}
