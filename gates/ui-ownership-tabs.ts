import ts from "typescript";
import { resolveSymbol, propertyName } from "./fill-values.ts";
import { expressionTree } from "./ui-ownership-data.ts";

type TabIds = Map<ts.Symbol, Set<string>>;
export function uiTabSelections(sf: ts.SourceFile, checker: ts.TypeChecker): TabIds {
  const selections: TabIds = new Map();
  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttributes(node)) collectTabs(checker, node, selections);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return selections;
}
function attribute(node: ts.JsxAttributes, name: string): ts.Expression | undefined {
  const entry = node.properties.find((item) => ts.isJsxAttribute(item) && item.name.getText() === name);
  if (!entry || !ts.isJsxAttribute(entry) || !entry.initializer || !ts.isJsxExpression(entry.initializer))
    return undefined;
  return entry.initializer.expression;
}
function collectTabs(checker: ts.TypeChecker, node: ts.JsxAttributes, selections: TabIds): void {
  if (!hasTabContract(checker, node)) return;
  const selector = attribute(node, "activeId");
  const source = attribute(node, "items");
  const symbol = selector && resolveSymbol(checker, selector);
  if (!symbol || !source || !controlsSelection(checker, node, symbol)) return;
  const ids = selections.get(symbol) ?? new Set<string>();
  collectIds(checker, source, ids);
  selections.set(symbol, ids);
}
function collectIds(checker: ts.TypeChecker, source: ts.Expression, ids: Set<string>): void {
  for (const value of expressionTree(checker, source)) {
    if (!ts.isArrayLiteralExpression(value)) continue;
    for (const item of value.elements) {
      const id = literalId(checker, item);
      if (id !== undefined) ids.add(id);
    }
  }
}
function hasTabContract(checker: ts.TypeChecker, node: ts.JsxAttributes): boolean {
  const items = checker.getContextualType(node)?.getProperty("items");
  return (
    items?.declarations?.some(
      (decl) =>
        /\/packages\/contracts\/ui\/src\//.test(decl.getSourceFile().fileName) &&
        ts.isInterfaceDeclaration(decl.parent) &&
        decl.parent.name.text === "UiTabsProps",
    ) ?? false
  );
}
function controlsSelection(checker: ts.TypeChecker, node: ts.JsxAttributes, selector: ts.Symbol): boolean {
  const state = selector.valueDeclaration;
  const onSelect = attribute(node, "onSelect");
  if (!state || !ts.isBindingElement(state) || !onSelect || !ts.isArrayBindingPattern(state.parent)) return false;
  const [id, setter] = state.parent.elements;
  if (id !== state || !setter || !ts.isBindingElement(setter)) return false;
  return resolveSymbol(checker, onSelect) === resolveSymbol(checker, setter.name);
}
function literalId(checker: ts.TypeChecker, item: ts.Expression): string | undefined {
  if (!ts.isObjectLiteralExpression(item)) return undefined;
  const id = item.properties.find((member) => member.name && propertyName(checker, member.name) === "id");
  if (id && ts.isPropertyAssignment(id) && ts.isStringLiteralLike(id.initializer)) return id.initializer.text;
  return undefined;
}
export function isUiTab(checker: ts.TypeChecker, tabs: TabIds, expression: ts.Expression, value: string): boolean {
  const selector = resolveSymbol(checker, expression);
  return selector !== undefined && (tabs.get(selector)?.has(value) ?? false);
}
