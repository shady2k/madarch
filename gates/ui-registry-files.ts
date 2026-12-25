import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, type Violation } from "./scan.ts";
import { APPROVED_UI_PLUGINS } from "./ui-approved-plugins.ts";
import catalog from "./ui-catalog-allowlist.json";

const OPTIONAL = new Set([
  "ui.master-detail",
  "ui.charts",
  "ui.reading-content",
  "ui.reading-workspace",
  "ui.file-card",
  "ui.log-viewer",
  "ui.checkbox",
  "ui.choice-card",
  "ui.date-time-field",
  "ui.radio-group",
  "ui.segmented-bar",
  "ui.segmented-choice",
  "ui.toggle",
  "ui.offline-action",
  "ui.work-view",
]);

const PLUGIN = /^plugins\//;
export const PROVIDER = /^plugins\/ui\/(?!theme-)[^/]+\//;
export const CONSUMER = /^(?:plugins\/(?:view|page|nav|interface\/web|preset)\/|apps\/)/;

export function packageKey(file: string): string {
  const parts = file.split("/");
  return parts[0] === "plugins" ? parts.slice(0, 3).join("/") : parts.slice(0, 2).join("/");
}

export function isRegistrySource(file: string): boolean {
  return PLUGIN.test(file) || CONSUMER.test(file);
}

export function mayDeclareSlot(node: ts.ObjectLiteralExpression): boolean {
  return node.properties.some((prop) => {
    if (ts.isSpreadAssignment(prop)) return true;
    if (ts.isComputedPropertyName(prop.name)) return true;
    return (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === "slot";
  });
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

export function checkUiPluginDirs(root: string, files: readonly string[], out: Violation[]): void {
  for (const pkg of [...listUiPluginDirs(root, files)].sort()) {
    if (!Object.hasOwn(APPROVED_UI_PLUGINS, pkg)) {
      add(out, "ui-arch/unapproved-ui-plugin", pkg, 1, `${pkg} is not in gates/ui-approved-plugins.ts`);
    }
  }
}

export function allowedCatalog(out: Violation[]): Set<string> {
  const allowed = new Set<string>();
  for (const [id, entry] of Object.entries(catalog)) {
    if (OPTIONAL.has(id) && typeof entry.reason === "string" && entry.reason.trim()) allowed.add(id);
    else add(out, "ui-arch/ui-plugin-registry", "gates/ui-catalog-allowlist.json", 1, `Invalid catalog entry ${id}`);
  }
  return allowed;
}
