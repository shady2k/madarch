import ts from "typescript";
import type { Context } from "./ui-ownership-assets.ts";

// ALX-5149 §3.5. Each entry applies to a direct literal in one top-level Set.
const platformTokens = [
  {
    file: "plugins/interface/web/src/platform-assets.ts",
    binding: "RESERVED",
    token: "class",
    owner: "ECMAScript binding identifiers",
    reason: "collectObjectKeys rejects reserved names before emitting export const declarations",
  },
  {
    file: "plugins/interface/webhooks/src/inbound-rules.ts",
    binding: "FORBIDDEN_KEYS",
    token: "role",
    owner: "Inbound webhook payload protocol",
    reason: "findForbiddenKey rejects protocol control keys during payload validation",
  },
  {
    file: "plugins/ui/button/src/styles.ts",
    binding: "DISPLAY_TOKENS",
    token: "block",
    owner: "CSS display keywords",
    reason: "layoutClasses checks whether caller className already specifies a CSS display utility",
  },
] as const;

export function platformSetToken(ctx: Context, node: ts.NewExpression): string | undefined {
  const binding = topLevelConst(node);
  if (!binding || !isNativeSet(ctx.checker, node.expression)) return undefined;
  return platformTokens.find((entry) => entry.file === ctx.file && entry.binding === binding)?.token;
}

function topLevelConst(node: ts.NewExpression): string | undefined {
  const declaration = node.parent;
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return undefined;
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return undefined;
  const statement = list.parent;
  if (ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent)) return declaration.name.text;
  return undefined;
}

function isNativeSet(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  if (!ts.isIdentifier(expression) || expression.text !== "Set") return false;
  return (
    checker.getSymbolAtLocation(expression)?.declarations?.every((decl) => decl.getSourceFile().hasNoDefaultLib) ??
    false
  );
}
