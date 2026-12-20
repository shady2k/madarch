import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import catalog from "./ui-catalog-allowlist.json";
import { objectProperty, staticStrings } from "./ui-static-values.ts";

const OPTIONAL = new Set(["ui.master-detail", "ui.charts", "ui.reading-content", "ui.file-card", "ui.log-viewer"]);
const PROVIDER = /^plugins\/ui\/(?!theme-)[^/]+\//;
const CONSUMER = /^(?:plugins\/(?:view|nav|interface\/web|preset)\/|apps\/)/;

export function isRegistrySource(file: string): boolean {
  return PROVIDER.test(file) || CONSUMER.test(file);
}

export class UiKitRegistry {
  private readonly providers: { id: string; file: string; line: number }[] = [];
  private readonly consumers = new Set<string>();

  collect(node: ts.ObjectLiteralExpression, file: string, checker: ts.TypeChecker): void {
    const slot = objectProperty(node, "slot");
    const ids = staticStrings(objectProperty(node, "componentId"), checker);
    if (PROVIDER.test(file) && staticStrings(slot, checker).includes("component")) {
      for (const id of ids) this.providers.push({ id, file, line: lineOf(node.getSourceFile(), node.getStart()) });
    }
    if (CONSUMER.test(file) && !slot) {
      for (const id of ids) this.consumers.add(id);
    }
  }

  check(out: Violation[]): void {
    const allowed = new Set<string>();
    for (const [id, entry] of Object.entries(catalog)) {
      if (OPTIONAL.has(id) && typeof entry.reason === "string" && entry.reason.trim()) allowed.add(id);
      else add(out, "ui-arch/ui-plugin-registry", "gates/ui-catalog-allowlist.json", 1, `Invalid catalog entry ${id}`);
    }
    for (const { id, file, line } of this.providers) {
      if (allowed.has(id) || this.consumers.has(id)) continue;
      add(out, "ui-arch/ui-plugin-registry", file, line, `${id} has no consumer componentId`);
    }
  }
}
