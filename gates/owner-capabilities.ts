import ts from "typescript";
import { resolveSymbol, valueParts } from "./fill-values.ts";
import { packageDirOf } from "./policy.ts";
import { add, lineOf, type Violation } from "./scan.ts";
import { isStorageDriver, isStorageReader, mayGrantStorage, rawName } from "./storage-policy.ts";
import { TokenNames } from "./token-name.ts";

const manifestRead = new Set(["requires", "optional"]);
const grants = new Set(["read", "provide"]);
const testOnly = new Set([
  "tests/capabilities.test.ts",
  "tests/tracing-isolation.test.ts",
  "tests/ai-acp-accept-fx.ts",
  "tests/pg/plugin-isolated-boot-pg.test.ts",
  "tests/pg/workspace-settings.test.ts",
]);

// These exact fixtures exercise the kernel with deliberate synthetic storage grants.
type Member =
  | ts.PropertyAssignment
  | ts.ShorthandPropertyAssignment
  | ts.GetAccessorDeclaration
  | ts.PropertyDeclaration;
const member = (node: ts.Node): node is Member =>
  ts.isPropertyAssignment(node) ||
  ts.isShorthandPropertyAssignment(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isPropertyDeclaration(node);

const directMember = (entry: Member, field: Member): boolean =>
  ts.isPropertyAssignment(entry) && field.parent === entry.initializer;

export class OwnerCapabilities {
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly names: TokenNames,
  ) {}

  private hasStorage(node: ts.Expression, seen = new Set<ts.Node>()): boolean {
    if (seen.has(node)) return false;
    seen.add(node);
    if (this.names.string(node) === rawName || this.names.object(node) === rawName) return true;
    return valueParts(this.checker, node).some((part) => this.hasStorage(part, seen));
  }

  private grantId(parent: ts.Node): string | undefined {
    const entry = parent.parent;
    if (ts.isPropertyAssignment(entry)) return this.names.key(entry.name);
    if (ts.isArrayLiteralExpression(entry) && entry.elements[1] === parent) {
      const id = entry.elements[0];
      return id && this.names.string(id);
    }
    return undefined;
  }

  private memberStorage(node: Member): boolean {
    if (ts.isGetAccessorDeclaration(node)) {
      const visit = (part: ts.Node): boolean =>
        ts.isReturnStatement(part)
          ? !!part.expression && this.hasStorage(part.expression)
          : !!ts.forEachChild(part, visit);
      return !!node.body && visit(node.body);
    }
    const value = ts.isShorthandPropertyAssignment(node) ? node.name : node.initializer;
    return !!value && this.hasStorage(value);
  }

  private grantRule(node: Member): string | undefined {
    const key = this.names.key(node.name) ?? "";
    if (grants.has(key) && this.memberStorage(node)) {
      const id = this.grantId(node.parent);
      if (!mayGrantStorage(id, key === "provide")) return `grant ${key}: ${id ?? "unknown plugin"}`;
    }
    return this.copiedGrant(node, key);
  }

  private copiedGrant(node: Member, id: string): string | undefined {
    const type = this.checker.getTypeAtLocation(node);
    for (const field of grants) {
      if (mayGrantStorage(id, field === "provide")) continue;
      const decl = type.getProperty(field)?.valueDeclaration;
      if (this.copiedMember(node, decl)) return `grant ${field}: ${id || "unknown plugin"}`;
    }
    return undefined;
  }

  private copiedMember(node: Member, decl: ts.Node | undefined): boolean {
    return !!decl && member(decl) && !directMember(node, decl) && this.memberStorage(decl);
  }

  private manifestRule(node: Member, file: string): string | undefined {
    const key = this.names.key(node.name) ?? "";
    if (!manifestRead.has(key) && key !== "provides") return undefined;
    const dir = packageDirOf(file);
    const allowed = key === "provides" ? isStorageDriver(dir) : isStorageReader(dir, file);
    return !allowed && this.memberStorage(node) ? key : undefined;
  }

  private tokenRule(node: ts.Node, file: string): string | undefined {
    if (!ts.isCallExpression(node)) return undefined;
    const verb = this.method(node.expression);
    const target = node.arguments[0];
    if (!verb || !target || !this.hasStorage(target)) return undefined;
    const dir = packageDirOf(file);
    const allowed = verb === "provide" ? isStorageDriver(dir) : isStorageReader(dir, file);
    return allowed ? undefined : `raw storage token: ${verb}`;
  }

  private method(expr: ts.Expression): string | undefined {
    const name = ts.isPropertyAccessExpression(expr) ? expr.name.text : this.otherMethod(expr);
    return name === "get" || name === "provide" ? name : undefined;
  }

  private otherMethod(expr: ts.Expression): string | undefined {
    if (ts.isElementAccessExpression(expr)) return this.names.string(expr.argumentExpression);
    const decl = resolveSymbol(this.checker, expr)?.valueDeclaration;
    if (!decl || !ts.isBindingElement(decl)) return undefined;
    const key = decl.propertyName ?? decl.name;
    return ts.isPropertyName(key) ? this.names.key(key) : undefined;
  }

  private pluginRule(node: ts.Node, file: string): string | undefined {
    if (member(node)) return this.manifestRule(node, file);
    return this.tokenRule(node, file);
  }

  check(node: ts.Node, source: ts.SourceFile, file: string, out: Violation[]): void {
    const report = (rule: string, detail: string) => {
      add(out, rule, file, lineOf(source, node.getStart(source)), detail);
    };
    if (file.startsWith("plugins/")) {
      const hit = this.pluginRule(node, file);
      if (hit) report("G2/raw-storage-manifest", hit);
    }
    if (!this.inAssembly(file) || !member(node)) return;
    const grant = this.grantRule(node);
    if (grant) report("G2/raw-storage-grant", grant);
  }

  private inAssembly(file: string): boolean {
    return file.startsWith("apps/") || (/^(tests|test-support)\//.test(file) && !testOnly.has(file));
  }
}
