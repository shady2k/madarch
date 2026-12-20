import ts from "typescript";

function inner(node: ts.Expression): ts.Expression {
  while (wrapped(node)) node = node.expression;
  return node;
}

function wrapped(node: ts.Expression) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

function constInitializer(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): ts.Expression | undefined {
  if (!symbol) return undefined;
  const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const decl = resolved.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl) || !ts.isVariableDeclarationList(decl.parent)) return undefined;
  return decl.parent.flags & ts.NodeFlags.Const ? decl.initializer : undefined;
}

export class TokenNames {
  private readonly active = new Set<ts.Expression>();

  constructor(private readonly checker: ts.TypeChecker) {}

  private dereference(node: ts.Expression, symbol = this.checker.getSymbolAtLocation(node)): ts.Expression | undefined {
    return constInitializer(symbol, this.checker);
  }

  private evaluate<T>(node: ts.Expression, read: (expression: ts.Expression) => T | undefined): T | undefined {
    const expression = inner(node);
    if (this.active.has(expression)) return undefined;
    this.active.add(expression);
    try {
      return read(expression);
    } finally {
      this.active.delete(expression);
    }
  }

  private template(node: ts.TemplateExpression): string | undefined {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const part = this.string(span.expression);
      if (part === undefined) return undefined;
      value += part + span.literal.text;
    }
    return value;
  }

  private concatenate(node: ts.BinaryExpression): string | undefined {
    if (node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return undefined;
    const left = this.string(node.left);
    const right = this.string(node.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }

  private propertyAccess(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
    const property = ts.isPropertyAccessExpression(node) ? node.name.text : this.string(node.argumentExpression);
    return property === "name" || property === "version" ? this.object(node.expression, property) : undefined;
  }

  private evaluatedString(node: ts.Expression): string | undefined {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) return this.template(node);
    if (ts.isBinaryExpression(node)) return this.concatenate(node);
    return this.referencedString(node);
  }

  private referencedString(node: ts.Expression): string | undefined {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const value = this.propertyAccess(node);
      if (value !== undefined) return value;
    }
    const initializer = this.dereference(node);
    if (initializer) return this.string(initializer);
    const type = this.checker.getTypeAtLocation(node);
    return type.isStringLiteral() ? type.value : undefined;
  }

  string(node: ts.Expression): string | undefined {
    return this.evaluate(node, (expression) => this.evaluatedString(expression));
  }

  object(node: ts.Expression, property = "name"): string | undefined {
    return this.evaluate(node, (expression) => {
      if (ts.isObjectLiteralExpression(expression)) return this.members(expression.properties, property);
      const initializer = this.dereference(expression);
      return initializer && this.object(initializer, property);
    });
  }

  key(name: ts.PropertyName): string | undefined {
    if (ts.isComputedPropertyName(name)) return this.string(name.expression);
    return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
  }

  memberValue(member: ts.ObjectLiteralElementLike | ts.ClassElement): ts.Expression | undefined {
    if (ts.isPropertyAssignment(member) || ts.isPropertyDeclaration(member)) return member.initializer;
    if (ts.isShorthandPropertyAssignment(member)) {
      return constInitializer(this.checker.getShorthandAssignmentValueSymbol(member), this.checker);
    }
    if (ts.isGetAccessorDeclaration(member)) {
      return member.body?.statements.find(ts.isReturnStatement)?.expression;
    }
    return undefined;
  }

  members(members: readonly (ts.ObjectLiteralElementLike | ts.ClassElement)[], property = "name"): string | undefined {
    for (const member of [...members].reverse()) {
      if (ts.isSpreadAssignment(member)) {
        const name = this.object(member.expression, property);
        if (name !== undefined) return name;
      } else if (member.name && this.key(member.name) === property) {
        const value = this.memberValue(member);
        return value && this.string(value);
      }
    }
    return undefined;
  }
}
