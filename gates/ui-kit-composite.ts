import path from "node:path";
import ts from "typescript";
import { add, lineOf, readJson, warn, type JsonObject, type Violation } from "./scan.ts";
import { CARD_TAGS, cardClasses, jsxClasses } from "./ui-kit-classes.ts";
import { arbitraryTracks, isGridContainer } from "./ui-kit-grid.ts";

const ATOMIC_UI = /^plugins\/ui\/(?:table|collection-view|card|log-viewer|definition-list)\//;
const UI_FILE = /^plugins\/ui\/[^/]+\//;
const PAGE_FILE = /^plugins\/page\//;
const TABLE_GRID_RULE = "ui-arch/no-handrolled-table-grid";
const CARD_GRID_RULE = "ui-arch/no-handrolled-card-grid";

type CompositeEnv = {
  readonly allowlist: ReadonlySet<string>;
  readonly frozen: readonly string[];
};

export function loadCompositeEnv(root: string): CompositeEnv {
  return { allowlist: loadAllowlist(root), frozen: loadFrozen(root) };
}

function readOptionalJson(file: string): JsonObject | undefined {
  try {
    return readJson(file);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    throw error;
  }
}

function loadAllowlist(root: string): Set<string> {
  const raw = readOptionalJson(path.join(root, "gates/ui-kit-grid-allowlist.json"));
  if (!raw) return new Set();
  return new Set(
    Object.entries(raw)
      .filter(([, reason]) => typeof reason === "string" && reason.trim() !== "")
      .map(([file]) => file),
  );
}

function loadFrozen(root: string): string[] {
  const map = readOptionalJson(path.join(root, "docs/doop-ui-kit-map.json"));
  if (!map) return [];
  const plugins = Array.isArray(map.plugins) ? map.plugins : [];
  return plugins
    .filter((entry): entry is JsonObject => typeof entry === "object" && entry !== null)
    .filter((entry) => entry.status === "blocked_doop_regression" && typeof entry.directory === "string")
    .map((entry) => `plugins/ui/${typeof entry.directory === "string" ? entry.directory : ""}/`);
}

function cardElementIn(node: ts.Node, checker: ts.TypeChecker): ts.JsxOpeningLikeElement | undefined {
  let found: ts.JsxOpeningLikeElement | undefined;
  const visit = (child: ts.Node): void => {
    if (found) return;
    if (ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) {
      if (CARD_TAGS.has(child.tagName.getText()) && cardClasses(jsxClasses(child, checker))) {
        found = child;
        return;
      }
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function mapCallback(node: ts.Node): ts.ArrowFunction | ts.FunctionExpression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  if (node.expression.name.text !== "map") return undefined;
  const callback = node.arguments[0];
  if (!callback) return undefined;
  return ts.isArrowFunction(callback) || ts.isFunctionExpression(callback) ? callback : undefined;
}

function mappedCard(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): ts.JsxOpeningLikeElement | undefined {
  const element = node.parent;
  if (!ts.isJsxElement(element)) return undefined;
  let found: ts.JsxOpeningLikeElement | undefined;
  const visit = (child: ts.Node): void => {
    if (found) return;
    const callback = mapCallback(child);
    if (callback) found = cardElementIn(callback.body, checker);
    if (!found) ts.forEachChild(child, visit);
  };
  visit(element);
  return found;
}

function report(
  out: Violation[],
  file: string,
  node: ts.Node,
  rule: string,
  message: string,
  frozen: readonly string[],
): void {
  const line = lineOf(node.getSourceFile(), node.getStart());
  if (frozen.some((prefix) => file.startsWith(prefix)))
    warn(out, rule, file, line, `${message} (frozen by blocked_doop_regression; see ALX-5546)`);
  else add(out, rule, file, line, message);
}

function checkedFile(file: string, env: CompositeEnv): boolean {
  if (!PAGE_FILE.test(file) && !UI_FILE.test(file)) return false;
  return !env.allowlist.has(file) && !ATOMIC_UI.test(file);
}

function reportTableGrid(
  node: ts.JsxOpeningLikeElement,
  file: string,
  classes: readonly string[],
  out: Violation[],
  env: CompositeEnv,
): void {
  if (!arbitraryTracks(classes).some((count) => count >= 3)) return;
  const page = PAGE_FILE.test(file);
  const message = page
    ? "Mount ui.collection-view instead of a hand-rolled table grid"
    : "Compose ui.table or ui.collection-view instead of a hand-rolled table grid";
  report(out, file, node, TABLE_GRID_RULE, message, env.frozen);
}

function reportCardGrid(
  node: ts.JsxOpeningLikeElement,
  file: string,
  checker: ts.TypeChecker,
  classes: readonly string[],
  out: Violation[],
  env: CompositeEnv,
): void {
  if (!UI_FILE.test(file) || !isGridContainer(classes) || !mappedCard(node, checker)) return;
  report(
    out,
    file,
    node,
    CARD_GRID_RULE,
    "Mount ui.card inside ui.collection-view instead of a hand-rolled card grid",
    env.frozen,
  );
}

export function checkCompositeSurface(
  node: ts.JsxOpeningLikeElement,
  file: string,
  checker: ts.TypeChecker,
  out: Violation[],
  env: CompositeEnv,
): void {
  if (!checkedFile(file, env)) return;
  const classes = jsxClasses(node, checker);
  reportTableGrid(node, file, classes, out, env);
  reportCardGrid(node, file, checker, classes, out, env);
}
