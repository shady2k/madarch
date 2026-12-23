import path from "node:path";
import { walkFiles, type Violation } from "./scan.ts";
import { checkSdkContracts } from "./sdk-contract-rules.ts";
import { loadSdkProgram } from "./sdk-contracts.ts";
import { checkPluginCssFile, checkSdkDom } from "./sdk-dom-rules.ts";

const UI_DOM_CATEGORY_RE = /^plugins\/(?:view|page|nav|ui)\/[^/]+\//;

function isUiDomFile(file: string, themePkgs: ReadonlySet<string>): boolean {
  if (!UI_DOM_CATEGORY_RE.test(file)) return false;
  return !themePkgs.has(file.split("/").slice(0, 3).join("/"));
}

export function runSdkBoundary(root: string): Violation[] {
  const out: Violation[] = [];
  const sdk = loadSdkProgram(root);
  for (const file of sdk.pluginFiles) {
    const sf = sdk.program.getSourceFile(path.resolve(root, file));
    if (!sf) continue;
    checkSdkContracts(sf, file, sdk, out);
    if (isUiDomFile(file, sdk.themePkgs)) checkSdkDom(sf, file, sdk, out);
  }
  for (const file of walkFiles(root, new Set([".css"])).filter((f) => isUiDomFile(f, sdk.themePkgs))) {
    checkPluginCssFile(root, file, out);
  }
  return out;
}
