import ts from "typescript";
import { valueParts } from "./fill-values.ts";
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
]);

// These exact fixtures exercise the kernel with deliberate synthetic storage grants.
type Assignment = ts.PropertyAssignment | ts.ShorthandPropertyAssignment;
const assignment = (node: ts.Node): node is Assignment =>
  ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node);
const value = (node: Assignment): ts.Expression => (ts.isPropertyAssignment(node) ? node.initializer : node.name);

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

  private grantRule(node: ts.PropertyAssignment | ts.ShorthandPropertyAssignment): string | undefined {
    const field = this.names.key(node.name) ?? "";
    if (!grants.has(field) || !this.hasStorage(value(node))) return undefined;
    const id = this.grantId(node.parent);
    return mayGrantStorage(id, field === "provide") ? undefined : `grant ${field}: ${id ?? "unknown plugin"}`;
  }

  private manifestRule(node: Assignment, file: string): string | undefined {
    const key = this.names.key(node.name) ?? "";
    if (!manifestRead.has(key) && key !== "provides") return undefined;
    const dir = packageDirOf(file);
    const allowed = key === "provides" ? isStorageDriver(dir) : isStorageReader(dir);
    return !allowed && this.hasStorage(value(node)) ? key : undefined;
  }

  private tokenRule(node: ts.Node, file: string): string | undefined {
    if (!ts.isCallExpression(node)) return undefined;
    const verb = this.method(node.expression);
    const target = node.arguments[0];
    if (!verb || !target || !this.hasStorage(target)) return undefined;
    const dir = packageDirOf(file);
    const allowed = verb === "provide" ? isStorageDriver(dir) : isStorageReader(dir);
    return allowed ? undefined : `raw storage token: ${verb}`;
  }

  private method(expr: ts.Expression): string | undefined {
    const name = ts.isPropertyAccessExpression(expr) ? expr.name.text : this.elementKey(expr);
    return name === "get" || name === "provide" ? name : undefined;
  }

  private elementKey(expr: ts.Expression): string | undefined {
    return ts.isElementAccessExpression(expr) ? this.names.string(expr.argumentExpression) : undefined;
  }

  private pluginRule(node: ts.Node, file: string): string | undefined {
    if (assignment(node)) return this.manifestRule(node, file);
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
    if (!this.inAssembly(file) || !assignment(node)) return;
    const grant = this.grantRule(node);
    if (grant) report("G2/raw-storage-grant", grant);
  }

  private inAssembly(file: string): boolean {
    return file.startsWith("apps/") || (file.startsWith("tests/") && !testOnly.has(file));
  }
}
