import path from "node:path";
import type { createWeb } from "@madarch/plugin-web";

type PrebuiltUiAssets = NonNullable<Parameters<typeof createWeb>[0]["prebuilt"]>;

const COLLECT_SCRIPT = `
import path from "node:path";
import { workspaceWeb } from "./apps/madarch/src/web.ts";
import { PLATFORM_MODULES } from "./plugins/interface/web/src/platform.ts";
import { localizationEntry } from "./plugins/platform/i18n/src/index.ts";

const root = process.argv[1];
const moduleKey = (mod) => {
  if (mod.slot === "component") return "component:" + mod.componentId;
  if (mod.slot === "renderer") return "renderer:" + mod.formats.join(",");
  if (mod.slot === "page") return "page:" + mod.pageId;
  return undefined;
};
const buildMin = async (entry, external) => {
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    minify: true,
    throw: true,
    define: { "process.env.NODE_ENV": '"production"' },
    external,
  });
  const first = outputs[0];
  if (!first) throw new Error("Missing bundle output for " + entry);
  return first.text();
};
const buildStyle = async (entry) => {
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    minify: false,
    throw: true,
    packages: "external",
  });
  return outputs[0] ? outputs[0].text() : "";
};
const web = workspaceWeb({ health: () => ({ live: true, ready: true }), plugins: () => [] });
const mods = [];
for (const plugin of web.plugins) {
  if (plugin.manifest.id === "web") continue;
  plugin.setup({
    provide: (_token, value) => {
      if (Array.isArray(value)) mods.push(...value);
      else if (value) mods.push(value);
    },
  });
}
const platform = [...PLATFORM_MODULES];
const [shell, platformRuntime, localization] = await Promise.all([
  buildMin(path.join(root, "plugins/interface/web/src/browser.ts"), platform),
  buildMin(path.join(root, "plugins/interface/web/src/platform-runtime.ts"), []),
  buildMin(localizationEntry, platform),
]);
const modules = [];
const byPath = new Map();
const byKey = {};
const styles = {};
for (const mod of mods) {
  const key = moduleKey(mod);
  if (!key || !mod.entry) continue;
  let index = byPath.get(mod.entry);
  if (index === undefined) {
    index = modules.length;
    byPath.set(mod.entry, index);
    modules.push(await buildMin(mod.entry, platform));
  }
  byKey[key] = index;
  if (mod.slot === "renderer") styles[key] = await buildStyle(mod.entry).catch(() => "");
}
process.stdout.write(JSON.stringify({ shell, platformRuntime, localization, modules, byKey, styles }));
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function isNumberRecord(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "number");
}

function isPrebuiltUiAssets(value: unknown): value is PrebuiltUiAssets {
  if (!isRecord(value)) return false;
  return (
    typeof value.shell === "string" &&
    typeof value.platformRuntime === "string" &&
    typeof value.localization === "string" &&
    Array.isArray(value.modules) &&
    value.modules.every((item: unknown) => typeof item === "string") &&
    isNumberRecord(value.byKey) &&
    isStringRecord(value.styles)
  );
}

function buildPrebuiltUi(): PrebuiltUiAssets | undefined {
  if (Bun.main !== "" || process.env.MADARCH_UI_MACRO_COLLECT === "1") return undefined;
  const root = path.resolve(import.meta.dirname, "../../..");
  const proc = Bun.spawnSync([process.execPath, "-e", COLLECT_SCRIPT, root], {
    cwd: root,
    env: { ...process.env, MADARCH_UI_MACRO_COLLECT: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const stderr = proc.stderr.toString("utf8").trim();
    throw new Error(`UI asset bundling failed (exit ${String(proc.exitCode)}): ${stderr}`);
  }
  const parsed: unknown = JSON.parse(proc.stdout.toString("utf8"));
  if (!isPrebuiltUiAssets(parsed)) throw new Error("UI asset bundling returned an invalid payload");
  return parsed;
}

export function prebuiltWebOption(): { readonly prebuilt?: PrebuiltUiAssets } {
  const prebuilt = buildPrebuiltUi();
  return prebuilt ? { prebuilt } : {};
}
