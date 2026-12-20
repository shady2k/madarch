import fs from "node:fs";
import path from "node:path";

// These classes identify the existing view or navigation roots for the shell and browser tests.
const ROOT_HOOKS: Readonly<Record<string, string>> = {
  "plugins/nav/sidebar": "ui-sidebar",
  "plugins/view/collection": "ui-collection-view",
  "plugins/view/home": "ui-home-view",
  "plugins/view/object-page": "ui-object-page",
  "plugins/view/onboarding": "ui-onboarding-view",
  "plugins/view/relations": "ui-relations-view",
};

export function themeClasses(root: string, files: readonly string[]): Set<string> {
  const classes = new Set<string>();
  for (const file of files) {
    if (!file.startsWith("plugins/ui/theme-default/src/styles/") || !file.endsWith(".css")) continue;
    const css = fs.readFileSync(path.join(root, file), "utf8");
    for (const name of selectorClasses(css)) classes.add(name);
  }
  return classes;
}

function selectorClasses(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "");
  const selectors = [...source.matchAll(/([^{};]+)\{/g)].map((match) => match[1] ?? "");
  return selectors.flatMap((selector) => [...selector.matchAll(/\.([\w-]+)/g)].map((match) => match[1] ?? ""));
}

export function isDeadClass(name: string, file: string, classes: ReadonlySet<string>): boolean {
  if (!/^(?:record-section$|ui-[\w-]+$)/.test(name)) return false;
  const owner = file.split("/").slice(0, 3).join("/");
  return !classes.has(name) && ROOT_HOOKS[owner] !== name;
}
