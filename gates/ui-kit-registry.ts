import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { APPROVED_UI_PLUGINS, approvedComponentIds } from "./ui-approved-plugins.ts";
import catalog from "./ui-catalog-allowlist.json";
import { propExpr, resolveComponentIds } from "./ui-component-ids.ts";
import { staticStrings } from "./ui-static-values.ts";

const OPTIONAL = new Set(["ui.master-detail", "ui.charts", "ui.reading-content", "ui.file-card", "ui.log-viewer"]);
const PLUGIN = /^plugins\//;
const PROVIDER = /^plugins\/ui\/(?!theme-)[^/]+\//;
const CONSUMER = /^(?:plugins\/(?:view|nav|interface\/web|preset)\/|apps\/)/;
const WEB_ASSET_ADAPTER = "plugins/interface/web/src/ui-assets.ts";

function packageKey(file: string): string {
  const parts = file.split("/");
  return parts[0] === "plugins" ? parts.slice(0, 3).join("/") : parts.slice(0, 2).join("/");
}

export function isRegistrySource(file: string): boolean {
  return PLUGIN.test(file) || CONSUMER.test(file);
}

function isWebContributionForwarder(node: ts.ObjectLiteralExpression, file: string): boolean {
  if (file !== WEB_ASSET_ADAPTER || !propExpr(node, "url")) return false;
  const fn = ts.findAncestor(node, ts.isFunctionDeclaration);
  return fn?.name?.text === "named";
}

function listUiPluginDirs(root: string, files: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const file of files) {
    const [, group, pkg] = file.split("/");
    if (file.startsWith("plugins/ui/") && group === "ui" && pkg) found.add(`plugins/ui/${pkg}`);
  }
  const uiDir = path.join(root, "plugins/ui");
  if (!fs.existsSync(uiDir)) return found;
  for (const entry of fs.readdirSync(uiDir, { withFileTypes: true })) {
    if (entry.isDirectory()) found.add(`plugins/ui/${entry.name}`);
  }
  return found;
}

function checkUiPluginDirs(root: string, files: readonly string[], out: Violation[]): void {
  for (const pkg of [...listUiPluginDirs(root, files)].sort()) {
    if (!Object.hasOwn(APPROVED_UI_PLUGINS, pkg)) {
      add(out, "ui-arch/unapproved-ui-plugin", pkg, 1, `${pkg} is not in gates/ui-approved-plugins.ts`);
    }
  }
}

type ProviderEntry = { id: string; file: string; line: number; unresolved?: boolean };

export class UiKitRegistry {
  private readonly providers: ProviderEntry[] = [];
  private readonly consumers = new Map<string, Set<string>>();

  private addConsumer(id: string, file: string): void {
    const owners = this.consumers.get(id) ?? new Set<string>();
    owners.add(packageKey(file));
    this.consumers.set(id, owners);
  }

  private collectProvider(node: ts.ObjectLiteralExpression, file: string, checker: ts.TypeChecker): void {
    if (isWebContributionForwarder(node, file)) return;
    const line = lineOf(node.getSourceFile(), node.getStart());
    const ids = resolveComponentIds(propExpr(node, "componentId"), checker);
    if (!ids?.length) this.providers.push({ id: "<unresolved>", file, line, unresolved: true });
    else for (const id of new Set(ids)) this.providers.push({ id, file, line });
  }

  collect(node: ts.ObjectLiteralExpression, file: string, checker: ts.TypeChecker): void {
    const slot = propExpr(node, "slot");
    if (isRegistrySource(file) && staticStrings(slot, checker).includes("component")) {
      this.collectProvider(node, file, checker);
    }
    if (!CONSUMER.test(file) || slot) return;
    for (const id of staticStrings(propExpr(node, "componentId"), checker)) this.addConsumer(id, file);
    for (const id of staticStrings(propExpr(node, "rootComponentId"), checker)) this.addConsumer(id, file);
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

  private checkApproved(entry: ProviderEntry, out: Violation[]): void {
    const pkg = packageKey(entry.file);
    const allowed = approvedComponentIds(pkg);
    if (entry.unresolved || !allowed?.has(entry.id)) {
      const msg = entry.unresolved
        ? `slot "component" has unresolved componentId`
        : `${entry.id} in ${pkg} is not in gates/ui-approved-plugins.ts`;
      add(out, "ui-arch/unapproved-ui-plugin", entry.file, entry.line, msg);
    }
  }

  private checkUsage(entry: ProviderEntry, seen: Map<string, string>, allowed: Set<string>, out: Violation[]): void {
    const existing = seen.get(entry.id);
    if (existing) {
      add(
        out,
        "ui-arch/ui-plugin-registry",
        entry.file,
        entry.line,
        `duplicate provider for ${entry.id} (${existing})`,
      );
    } else seen.set(entry.id, entry.file);
    if (PROVIDER.test(entry.file) && !allowed.has(entry.id) && !this.isConsumedExternally(entry.id, entry.file)) {
      add(out, "ui-arch/ui-plugin-registry", entry.file, entry.line, `${entry.id} has no consumer componentId`);
    }
  }

  check(out: Violation[], root = "", files: readonly string[] = []): void {
    if (root) checkUiPluginDirs(root, files, out);
    const allowed = this.allowedCatalog(out);
    const seen = new Map<string, string>();
    for (const entry of this.providers) {
      this.checkApproved(entry, out);
      if (!entry.unresolved) this.checkUsage(entry, seen, allowed, out);
    }
  }
}
