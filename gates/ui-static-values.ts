import ts from "typescript";

export function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

export function objectProperty(node: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const property = node.properties.find((item) => item.name && propertyName(item.name) === name);
  if (property && ts.isPropertyAssignment(property)) return property.initializer;
  return undefined;
}

export function staticStrings(node: ts.Node | undefined, checker: ts.TypeChecker, seen = new Set<ts.Node>()): string[] {
  if (!node || seen.has(node)) return [];
  seen.add(node);
  const values = (child: ts.Node | undefined): string[] => staticStrings(child, checker, seen);
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return [node.text];
  if (ts.isIdentifier(node)) return values(constInitializer(node, checker));
  return expressionStrings(node, values);
}

function constInitializer(node: ts.Identifier, checker: ts.TypeChecker): ts.Expression | undefined {
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration)) return undefined;
  return declaration.parent.flags & ts.NodeFlags.Const ? declaration.initializer : undefined;
}

function expressionStrings(node: ts.Node, values: (node: ts.Node | undefined) => string[]): string[] {
  if (
    ts.isJsxExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isSpreadElement(node)
  )
    return values(node.expression);
  if (ts.isTemplateExpression(node))
    return [node.head.text, ...node.templateSpans.flatMap((s) => [...values(s.expression), s.literal.text])];
  return composedStrings(node, values);
}

function composedStrings(node: ts.Node, values: (node: ts.Node | undefined) => string[]): string[] {
  if (ts.isConditionalExpression(node)) return [...values(node.whenTrue), ...values(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return [...values(node.left), ...values(node.right)];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(values);
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    /^(?:cn|clsx|classNames)$/.test(node.expression.text)
  ) {
    return node.arguments.flatMap(values);
  }
  if (ts.isObjectLiteralExpression(node))
    return node.properties.flatMap((item) => (item.name ? (propertyName(item.name) ?? []) : []));
  return [];
}

export function jsxAttribute(node: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return node.attributes.properties.find(
    (item): item is ts.JsxAttribute => ts.isJsxAttribute(item) && ts.isIdentifier(item.name) && item.name.text === name,
  );
}

export function isChoiceMenu(tag: ts.JsxTagNameExpression, checker: ts.TypeChecker): boolean {
  const declaration = checker.getSymbolAtLocation(tag)?.declarations?.[0];
  if (declaration && ts.isImportSpecifier(declaration))
    return (declaration.propertyName ?? declaration.name).text === "ChoiceMenu";
  if (ts.isPropertyAccessExpression(tag)) return tag.name.text === "ChoiceMenu";
  return ts.isIdentifier(tag) && tag.text === "ChoiceMenu";
}
