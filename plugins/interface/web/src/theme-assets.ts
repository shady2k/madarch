import tailwind from "tailwindcss/index.css" with { type: "text" };
import { compile } from "tailwindcss";
import type { UiModule } from "@madarch/contract-ui";

type ThemeModule = Extract<UiModule, { readonly slot: "theme" }>;

const FALLBACK_CSS = `:root { color-scheme: light dark; }\nbody { margin: 0; font-family: system-ui, sans-serif; }\n`;
const CLASS_TOKEN_RE = /[A-Za-z0-9_:/[\](),.%!+&-]+/g;
const ASSET_NAME_RE = /^[A-Za-z0-9._-]+\.woff2$/;
const ARBITRARY_PROPERTY_RE = /^\[[A-Za-z_&-][A-Za-z0-9_.*>&\s-]*:[^[\]]+\]$/;
const ARBITRARY_VARIANT_RE = /^\[[A-Za-z_&-][A-Za-z0-9_.*>&:\s-]*\]:.+$/;

function isBalanced(token: string, open: string, close: string): boolean {
  let depth = 0;
  for (const ch of token) {
    if (ch === open) depth += 1;
    else if (ch === close) depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

function isValidCandidate(token: string): boolean {
  if (!isBalanced(token, "[", "]") || !isBalanced(token, "(", ")") || token.includes("][")) return false;
  if (token.startsWith("[")) return ARBITRARY_PROPERTY_RE.test(token) || ARBITRARY_VARIANT_RE.test(token);
  return true;
}

function collectCandidates(sources: readonly string[]): string[] {
  const tokens = new Set<string>();
  for (const source of sources) {
    for (const [raw] of source.matchAll(CLASS_TOKEN_RE)) {
      const token = raw.replace(/^,+|,+$/g, "");
      if (token && isValidCandidate(token)) tokens.add(token);
    }
  }
  return [...tokens];
}

function activeTheme(modules: readonly UiModule[]): ThemeModule | undefined {
  return modules.find((mod): mod is ThemeModule => mod.slot === "theme");
}

function compileTheme(theme: ThemeModule) {
  const source = theme.css ?? FALLBACK_CSS;
  const input = source.includes('@import "tailwindcss"') ? source : `@import "tailwindcss";\n${source}`;
  return compile(input, {
    base: "",
    loadStylesheet(id) {
      const content = id === "tailwindcss" ? tailwind : theme.stylesheets?.[id];
      if (typeof content !== "string") throw new Error(`Unpublished theme stylesheet: ${id}`);
      return Promise.resolve({ path: id, base: "", content });
    },
  });
}

export function readThemeAsset(modules: readonly UiModule[], filename: string): Blob | undefined {
  if (!ASSET_NAME_RE.test(filename)) return undefined;
  return activeTheme(modules)?.fonts?.[filename];
}

function stylesheet(css: string): Blob {
  return new Blob([css], { type: "text/css; charset=utf-8" });
}

export function createThemeCssProvider(
  read: () => readonly UiModule[],
  sources: (modules: readonly UiModule[]) => Promise<readonly string[]>,
) {
  let previous: readonly UiModule[] = [];
  let built: Promise<Blob> | undefined;
  return async (): Promise<Blob> => {
    const modules = read();
    const theme = activeTheme(modules);
    if (!theme) return stylesheet(FALLBACK_CSS);
    if (!built || previous.length !== modules.length || previous.some((mod, i) => mod !== modules[i])) {
      previous = modules;
      built = Promise.all([compileTheme(theme), sources(modules)]).then(([compiled, inputs]) =>
        stylesheet(compiled.build(collectCandidates(inputs))),
      );
      const pending = built;
      void pending.catch(() => {
        if (built === pending) built = undefined;
      });
    }
    return built;
  };
}
