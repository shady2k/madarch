import path from "node:path";
import ts from "typescript";
import { checkFillImport, isFillPath, isGraphDependency, isCompositionPath } from "./fill-dependencies.ts";
import { add, lineOf, loadTsOptions, parseTs } from "./scan.ts";
import type { Violation } from "./scan.ts";
import { hasEntityIdShape, isIdDeclaration, isJoinCall } from "./fill-id.ts";
import { initializers, knownStrings, literalStrings, propertyName, resolveSymbol } from "./fill-values.ts";

import { collectEntityPrefixes, collectKinds, collectRelations, hasOwnerKinds } from "./fill-ownership.ts";

type Context = {
  root: string;
  relations: ReadonlySet<string>;
  checker: ts.TypeChecker;
  kinds: ReadonlySet<string>;
  entityNames: ReadonlySet<string>;
  program: ts.Program;
  report: (node: ts.Node, message: string) => void;
};

function producesValues(checker: ts.TypeChecker, value: ts.Expression): string[] {
  const type = checker.getTypeAtLocation(value);
  const alternatives = type.isUnion() ? type.types : [type];
  return [
    ...new Set([
      ...alternatives.flatMap((t) => literalStrings(t.getNumberIndexType() ?? t)),
      ...knownStrings(checker, value),
    ]),
  ];
}
function isRawFact(checker: ts.TypeChecker, name: string | undefined, value: ts.Expression): boolean {
  return name === "kind" && knownStrings(checker, value).some((kind) => kind === "node" || kind === "edge");
}

const isNonEntityPluginPath = (file: string): boolean => /^plugins\/(?!entity\/)[^/]+\/[^/]+\//.test(file);
const isPackagePath = (file: string): boolean => /^packages\//.test(file);

const DOMAIN_ENTITY_FIELD_KEYS = new Set(["name", "context", "decision", "consequences", "constraint", "schema"]);
const DOMAIN_RULE_PROPERTIES = new Set([
  "statusAliases",
  "sectionPatterns",
  "pathPattern",
  "idPattern",
  "titlePrefixPattern",
  "statusLinePattern",
  "frontmatterKinds",
]);
const SEMANTIC_PROP_NAMES = new Set(["produces", "entityKind", "relationType", "fields", ...DOMAIN_RULE_PROPERTIES]);

function checkProperty(
  ctx: Context,
  node: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
  scope: ScanScope,
): void {
  const name = propertyName(ctx.checker, node.name);
  const value = ts.isPropertyAssignment(node) ? node.initializer : node.name;
  if (scope === "fill") {
    if (isRawFact(ctx.checker, name, value)) ctx.report(node, "raw graph fact; submit an entity operation");
    if ((name === "requires" || name === "optional") && refersToGraph(ctx.checker, value))
      ctx.report(node, "manifest cannot request graph");
  }
  checkSemanticProperty(ctx, node, name, value, scope);
}

function checkSemanticProperty(
  ctx: Context,
  node: ts.Node,
  name: string | undefined,
  value: ts.Expression,
  scope: ScanScope,
): void {
  if (name === "produces") checkProduces(ctx, node, value);
  if (name === "entityKind") checkEntityKind(ctx, node, value, scope);
  if (name === "relationType") checkRelationType(ctx, node, value);
  if (name === "fields" && isEntityIntent(node.parent)) checkEntityFields(ctx, value);
  if (name && DOMAIN_RULE_PROPERTIES.has(name)) checkDomainRule(ctx, node, name, value);
}

function isLocalRuleValue(expr: ts.Expression): boolean {
  const cur = unwrapExpr(expr);
  if (ts.isRegularExpressionLiteral(cur)) return true;
  if (ts.isObjectLiteralExpression(cur)) return cur.properties.length > 0;
  if (ts.isArrayLiteralExpression(cur)) return cur.elements.length > 0;
  if (ts.isCallExpression(cur) && cur.expression.getText() === "Object.freeze" && cur.arguments[0]) {
    return isLocalRuleValue(cur.arguments[0]);
  }
  return false;
}

function checkDomainRule(ctx: Context, node: ts.Node, name: string, value: ts.Expression): void {
  if (hasOwnerKinds(ctx.checker, ctx.root, value, new Set(), ctx.program)) return;
  const resolved = unwrapExpr(value);
  if (isLocalRuleValue(resolved)) {
    ctx.report(node, `domain rule ${name} must use public entity metadata`);
    return;
  }
  for (const init of initializers(ctx.checker, resolved)) {
    if (isLocalRuleValue(init)) {
      ctx.report(node, `domain rule ${name} must use public entity metadata`);
      return;
    }
  }
}

function checkRelationType(ctx: Context, node: ts.Node, value: ts.Expression): void {
  const values = knownStrings(ctx.checker, value);
  if (values.length && !hasOwnerKinds(ctx.checker, ctx.root, value, new Set(), ctx.program)) {
    ctx.report(node, `relationType must use public entity metadata: ${values.join(", ")}`);
  }
}

function isEntityIntent(parent: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(parent)) return false;
  return parent.properties.some(
    (prop) =>
      ts.isPropertyAssignment(prop) &&
      prop.name.getText().replace(/^["']|["']$/g, "") === "intent" &&
      ts.isStringLiteralLike(prop.initializer) &&
      prop.initializer.text === "entity",
  );
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isNonNullExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function checkEntityFieldEntry(ctx: Context, prop: ts.ObjectLiteralElementLike, seen: Set<ts.Node>): void {
  if (ts.isPropertyAssignment(prop)) checkEntityFieldProp(ctx, prop, prop.name, prop.initializer);
  else if (ts.isShorthandPropertyAssignment(prop)) checkEntityFieldProp(ctx, prop, prop.name, prop.name);
  else if (ts.isSpreadAssignment(prop)) checkEntityFields(ctx, prop.expression, seen);
}

function freezeArgument(expr: ts.Expression): ts.Expression | undefined {
  return ts.isCallExpression(expr) && expr.expression.getText() === "Object.freeze" ? expr.arguments[0] : undefined;
}

function checkEntityFields(ctx: Context, fieldsExpr: ts.Expression, seen = new Set<ts.Node>()): void {
  const obj = unwrapExpr(fieldsExpr);
  if (seen.has(obj)) return;
  seen.add(obj);
  if (ts.isObjectLiteralExpression(obj)) {
    for (const prop of obj.properties) checkEntityFieldEntry(ctx, prop, seen);
    return;
  }
  const frozen = freezeArgument(obj);
  if (frozen) {
    checkEntityFields(ctx, frozen, seen);
    return;
  }
  for (const init of initializers(ctx.checker, obj)) checkEntityFields(ctx, init, seen);
}

function checkEntityFieldValue(ctx: Context, node: ts.Node, key: string, valueExpr: ts.Expression): void {
  if (key !== "tags" && key !== "status") return;
  if (hasOwnerKinds(ctx.checker, ctx.root, valueExpr, new Set(), ctx.program)) return;
  const literals = knownStrings(ctx.checker, valueExpr);
  if (literals.length) ctx.report(node, `entity fields.${key} must not hardcode values: ${literals.join(", ")}`);
}

function checkEntityFieldProp(ctx: Context, node: ts.Node, nameNode: ts.PropertyName, valueExpr: ts.Expression): void {
  const key = propertyName(ctx.checker, nameNode);
  if (!key) return;
  if (!ts.isComputedPropertyName(nameNode) && DOMAIN_ENTITY_FIELD_KEYS.has(key)) {
    ctx.report(node, `entity fields.${key} must use public entity field metadata`);
  }
  checkEntityFieldValue(ctx, node, key, valueExpr);
}

function checkAddRelationCall(ctx: Context, node: ts.CallExpression): void {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "addRelation") return;
  const arg = node.arguments[1];
  if (!arg || ts.isObjectLiteralExpression(unwrapExpr(arg))) return;
  checkRelationType(ctx, arg, arg);
}

function checkProduces(ctx: Context, node: ts.Node, value: ts.Expression): void {
  const kinds = producesValues(ctx.checker, value).filter((kind) => kind !== "*");
  checkKinds(ctx, node, kinds);
  if (
    (kinds.length || isProducer(ctx.checker, node.parent)) &&
    !hasOwnerKinds(ctx.checker, ctx.root, value, new Set(), ctx.program)
  )
    ctx.report(node, "produces must use public entity metadata");
}
function isProducer(checker: ts.TypeChecker, node: ts.Node): boolean {
  return ts.isObjectLiteralExpression(node) && !!checker.getTypeAtLocation(node).getProperty("run");
}

function checkEntityKind(ctx: Context, node: ts.Node, value: ts.Expression, scope: ScanScope): void {
  const kinds = knownStrings(ctx.checker, value);
  const relevant =
    scope === "plugin" ? kinds.filter((kind) => /^[\w-]+(?:\.[\w-]+)+$/.test(kind) || ctx.kinds.has(kind)) : kinds;
  checkKinds(ctx, node, relevant);
  if (relevant.length && !hasOwnerKinds(ctx.checker, ctx.root, value, new Set(), ctx.program))
    ctx.report(node, "entityKind must use public entity metadata");
}

function checkKinds(ctx: Context, node: ts.Node, kinds: readonly string[]): void {
  for (const kind of kinds) {
    if (!ctx.kinds.has(kind)) ctx.report(node, `unregistered entity kind: ${kind}`);
  }
}

function graphOrigin(checker: ts.TypeChecker, node: ts.Node): boolean {
  return (
    resolveSymbol(checker, node)?.declarations?.some((d) => isGraphDependency(d.getSourceFile().fileName)) ?? false
  );
}

function refersToGraph(checker: ts.TypeChecker, node: ts.Node, visited = new Set<ts.Node>()): boolean {
  if (visited.has(node)) return false;
  visited.add(node);
  if (isGraphName(checker, node)) return true;
  if (graphOrigin(checker, node)) return true;
  if (ts.isIdentifier(node) && bindingGraphToken(checker, node)) return true;
  return graphInSource(checker, node, visited);
}

function isGraphName(checker: ts.TypeChecker, node: ts.Node): boolean {
  return ts.isExpression(node)
    ? knownStrings(checker, node).includes("graph")
    : literalStrings(checker.getTypeAtLocation(node)).includes("graph");
}

function bindingGraphToken(checker: ts.TypeChecker, node: ts.Identifier): boolean {
  const decl = resolveSymbol(checker, node)?.valueDeclaration;
  if (!decl || !ts.isBindingElement(decl)) return false;
  const container = decl.parent.parent;
  return ts.isVariableDeclaration(container) && !!container.initializer && graphOrigin(checker, container.initializer);
}

function graphInSource(checker: ts.TypeChecker, node: ts.Node, visited: Set<ts.Node>): boolean {
  if (initializers(checker, node).some((init) => refersToGraph(checker, init, visited))) return true;
  return ts.forEachChild(node, (child) => refersToGraph(checker, child, visited) || undefined) ?? false;
}

type ScanScope = "fill" | "composition" | "plugin";

function checkDomainUse(ctx: Context, node: ts.Node, scope: ScanScope): void {
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) checkProperty(ctx, node, scope);
  if (ts.isCallExpression(node)) {
    checkAddRelationCall(ctx, node);
    if (scope === "fill" && node.arguments.some((arg) => refersToGraph(ctx.checker, arg)))
      ctx.report(node, "graph access; use operations");
  }
  if (scope === "fill" && isGraphMethod(ctx.checker, node))
    ctx.report(node, "direct graph method access; use operations");
}

function isGraphMethod(checker: ts.TypeChecker, node: ts.Node): boolean {
  if (!ts.isBindingElement(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node))
    return false;
  return checker
    .getTypeAtLocation(node)
    .getCallSignatures()
    .some((sig) => sig.declaration && isGraphDependency(sig.declaration.getSourceFile().fileName));
}

function scanFile(ctx: Context, sf: ts.SourceFile, scope: ScanScope): void {
  const visit = (node: ts.Node): void => {
    if (scope !== "plugin" && (isIdDeclaration(node) || hasEntityIdShape(ctx.checker, node)))
      ctx.report(node, "entity ID belongs to the owning entity plugin");
    checkDomainUse(ctx, node, scope);
    checkCopiedMetadata(ctx, node, scope === "fill");
    checkEntityRegex(ctx, node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function checkCopiedMetadata(ctx: Context, node: ts.Node, fill: boolean): void {
  if (!ts.isStringLiteralLike(node)) return;
  const isNamespaced = /^[\w-]+(?:\.[\w-]+)+$/.test(node.text);
  if (isNamespaced && ctx.relations.has(node.text))
    ctx.report(node, `relation must use public entity metadata: ${node.text}`);
  if (!fill && ctx.kinds.has(node.text)) ctx.report(node, `kind must use public entity metadata: ${node.text}`);
}

const isRegExpConstructor = (node: ts.Node): node is ts.CallExpression | ts.NewExpression =>
  (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "RegExp";
function regexSource(node: ts.Node): string | undefined {
  if (ts.isRegularExpressionLiteral(node)) {
    const text = node.getText();
    const end = text.lastIndexOf("/");
    return end > 0 ? text.slice(1, end) : undefined;
  }
  if (!isRegExpConstructor(node)) return undefined;
  const pattern = node.arguments?.[0];
  return pattern && ts.isStringLiteralLike(pattern) ? pattern.text : undefined;
}

const regexEscape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentionsEntity = (source: string, name: string): boolean =>
  new RegExp(`(?:^|[^a-z0-9-])${regexEscape(name)}(?:$|[^a-z0-9-])`).test(source);

function checkEntityRegex(ctx: Context, node: ts.Node): void {
  const source = regexSource(node);
  if (!source) return;
  const normalized = source.replace(/\\([.-])/g, "$1");
  const hit = [...ctx.entityNames].sort().find((name) => mentionsEntity(normalized, name));
  if (hit) ctx.report(node, `entity type regex must use public entity metadata: ${hit}`);
}

const isNamespacedLiteral = (node: ts.Node): boolean =>
  ts.isStringLiteralLike(node) && /^[\w-]+(?:\.[\w-]+)+$/.test(node.text);

function isSemanticNode(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === "addRelation";
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
    return SEMANTIC_PROP_NAMES.has(node.name.getText().replace(/^["']|["']$/g, ""));
  }
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
}

function needsTypeCheck(node: ts.Node): boolean {
  if (isIdDeclaration(node) || ts.isTemplateExpression(node) || isJoinCall(node) || regexSource(node)) return true;
  if (isNamespacedLiteral(node) || isSemanticNode(node)) return true;
  return ts.forEachChild(node, (child) => needsTypeCheck(child) || undefined) ?? false;
}

function scanImports(root: string, file: string, opts: ts.CompilerOptions, out: Violation[]): boolean {
  const sf = parseTs(root, file);
  const visit = (node: ts.Node): void => {
    const bad = checkFillImport(root, file, opts, node);
    if (bad) add(out, "G2/fill-dependency", file, lineOf(sf, node.getStart(sf)), bad);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return isFillPath(file) || needsTypeCheck(sf);
}

const isScannedPath = (file: string): boolean =>
  isNonEntityPluginPath(file) || isCompositionPath(file) || isPackagePath(file);
function entityNamesOf(kinds: ReadonlySet<string>, program: ts.Program, root: string) {
  const names = new Set<string>();
  for (const kind of kinds) {
    const dot = kind.lastIndexOf(".");
    if (dot >= 0 && dot < kind.length - 1) names.add(kind.slice(dot + 1));
  }
  for (const prefix of collectEntityPrefixes(program, root)) names.add(prefix);
  return names;
}
export function runFillBoundary(root: string, files: readonly string[]): Violation[] {
  const out: Violation[] = [];
  const opts = { ...loadTsOptions(root), allowJs: true, noEmit: true };
  const targets = files.filter((file) => isScannedPath(file) && scanImports(root, file, opts, out));
  if (targets.length === 0) return out;
  const program = ts.createProgram(
    files.filter((f) => /^(apps|packages|plugins)\//.test(f)).map((f) => path.resolve(root, f)),
    opts,
  );
  const checker = program.getTypeChecker();
  const kinds = collectKinds(program, root, checker);
  const entityNames = entityNamesOf(kinds, program, root);
  const relations = collectRelations(program, root);
  for (const file of targets) {
    const sf = program.getSourceFile(path.resolve(root, file));
    if (!sf) continue;
    const report = (node: ts.Node, message: string): void => {
      add(out, "G2/no-foreign-entity-hardcode", file, lineOf(sf, node.getStart(sf)), message);
    };
    const scope: ScanScope = isFillPath(file) ? "fill" : isCompositionPath(file) ? "composition" : "plugin";
    scanFile({ checker, entityNames, kinds, program, report, root, relations }, sf, scope);
  }
  return out;
}
