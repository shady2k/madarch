import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import catalog from "./ui-catalog-allowlist.json";
import { objectProperty, staticStrings } from "./ui-static-values.ts";

const OPTIONAL = new Set(["ui.master-detail", "ui.charts", "ui.reading-content", "ui.file-card", "ui.log-viewer"]);
const PLUGIN = /^plugins\//;
const PROVIDER = /^plugins\/ui\/(?!theme-)[^/]+\//;
const CONSUMER = /^(?:plugins\/(?:view|nav|interface\/web|preset)\/|apps\/)/;

function packageKey(file: string): string {
  const parts = file.split("/");
  return parts[0] === "plugins" ? parts.slice(0, 3).join("/") : parts.slice(0, 2).join("/");
}

export function isRegistrySource(file: string): boolean {
  return PLUGIN.test(file) || CONSUMER.test(file);
}

export class UiKitRegistry {
  private readonly providers: { id: string; file: string; line: number }[] = [];
  private readonly consumers = new Map<string, Set<string>>();

  private addConsumer(id: string, file: string): void {
    const owners = this.consumers.get(id) ?? new Set<string>();
    owners.add(packageKey(file));
    this.consumers.set(id, owners);
  }

  collect(node: ts.ObjectLiteralExpression, file: string, checker: ts.TypeChecker): void {
    const slot = objectProperty(node, "slot");
    const ids = staticStrings(objectProperty(node, "componentId"), checker);
    if (PLUGIN.test(file) && staticStrings(slot, checker).includes("component")) {
      for (const id of ids) this.providers.push({ id, file, line: lineOf(node.getSourceFile(), node.getStart()) });
    }
    if (CONSUMER.test(file) && !slot) {
      for (const id of ids) this.addConsumer(id, file);
      for (const id of staticStrings(objectProperty(node, "rootComponentId"), checker)) this.addConsumer(id, file);
    }
  }

  collectCall(node: ts.CallExpression, file: string, checker: ts.TypeChecker): void {
    if (!(PROVIDER.test(file) || CONSUMER.test(file)) || node.arguments.length === 0) return;
    if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== "component") return;
    for (const id of staticStrings(node.arguments[0], checker)) this.addConsumer(id, file);
  }

  owns(file: string, id: string): boolean {
    const owners = this.providers.filter((entry) => entry.id === id);
    const [owner] = owners;
    return owners.length === 1 && !!owner && PROVIDER.test(owner.file) && packageKey(owner.file) === packageKey(file);
  }

  private isConsumedExternally(id: string, file: string): boolean {
    const providerPkg = packageKey(file);
    const owners = this.consumers.get(id);
    return owners !== undefined && [...owners].some((owner) => owner !== providerPkg);
  }

  private allowedCatalog(out: Violation[]): Set<string> {
    const allowed = new Set<string>();
    for (const [id, entry] of Object.entries(catalog)) {
      if (OPTIONAL.has(id) && typeof entry.reason === "string" && entry.reason.trim()) allowed.add(id);
      else add(out, "ui-arch/ui-plugin-registry", "gates/ui-catalog-allowlist.json", 1, `Invalid catalog entry ${id}`);
    }
    return allowed;
  }

  check(out: Violation[]): void {
    const allowed = this.allowedCatalog(out);
    const seen = new Map<string, string>();
    for (const { id, file, line } of this.providers) {
      const existing = seen.get(id);
      if (existing) add(out, "ui-arch/ui-plugin-registry", file, line, `duplicate provider for ${id} (${existing})`);
      else seen.set(id, file);
      if (PROVIDER.test(file) && !allowed.has(id) && !this.isConsumedExternally(id, file)) {
        add(out, "ui-arch/ui-plugin-registry", file, line, `${id} has no consumer componentId`);
      }
    }
  }
}
