import path from "node:path";
import { createKernel } from "@madarch/kernel";
import { localizationEntry } from "@madarch/plugin-i18n";
import { createOperations } from "@madarch/plugin-operations";
import { createWeb } from "@madarch/plugin-web";
import { readHost } from "./host.ts";
import { workspaceUiPlugins } from "./web-plugins.ts";

type PrebuiltUiAssets = NonNullable<Parameters<typeof createWeb>[0]["prebuilt"]>;

const SLOTS = new Set<string>(["renderer", "component", "page", "theme"]);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringRecord = (v: unknown): v is Record<string, string> =>
  isRecord(v) && Object.values(v).every((item) => typeof item === "string");

function isRefRecord(value: unknown, count: number): boolean {
  if (!isRecord(value)) return false;
  return Object.values(value).every(
    (item) =>
      isRecord(item) &&
      Number.isInteger(item.index) &&
      (item.index as number) >= 0 &&
      (item.index as number) < count &&
      typeof item.slot === "string" &&
      SLOTS.has(item.slot) &&
      typeof item.id === "string",
  );
}

function isPrebuiltPayload(value: unknown): value is PrebuiltUiAssets {
  if (!isRecord(value) || !Array.isArray(value.modules)) return false;
  const stringsOk =
    typeof value.shell === "string" &&
    typeof value.platformRuntime === "string" &&
    typeof value.localization === "string" &&
    value.modules.every((item: unknown) => typeof item === "string");
  return stringsOk && isRefRecord(value.byKey, value.modules.length) && isStringRecord(value.styles);
}

async function runCollector(): Promise<void> {
  const { plugins, slots, grants } = workspaceUiPlugins();
  let collected: PrebuiltUiAssets | undefined;
  const ops = createOperations({ host: readHost({}), providers: [] });
  const web = createWeb(
    {
      health: () => ({ live: true, ready: true }),
      plugins: () => [],
      port: 0,
      localizationEntry,
      collectPrebuilt: (assets) => {
        collected = assets;
      },
    },
    slots,
  );
  const kernel = createKernel({
    plugins: [ops, ...plugins, web],
    grants: { ...grants, operations: { read: [], provide: ["operations"] } },
  });
  await kernel.start();
  await kernel.stop();
  if (!collected) throw new Error("Web asset collector produced no output");
  process.stdout.write(JSON.stringify(collected));
}

function buildPrebuiltUi(): PrebuiltUiAssets | undefined {
  if (Bun.main !== "") return undefined;
  const root = path.resolve(import.meta.dirname, "../../..");
  const script = path.join(import.meta.dirname, "ui-bundle-macro.ts");
  const proc = Bun.spawnSync([process.execPath, script], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    throw new Error(`UI asset bundling failed (exit ${String(proc.exitCode)}): ${proc.stderr.toString("utf8").trim()}`);
  }
  const parsed: unknown = JSON.parse(proc.stdout.toString("utf8"));
  if (!isPrebuiltPayload(parsed)) throw new Error("UI asset bundling returned an invalid payload");
  return parsed;
}

export function prebuiltWebOption(): { readonly prebuilt?: PrebuiltUiAssets } {
  const prebuilt = buildPrebuiltUi();
  return prebuilt ? { prebuilt } : {};
}

if (import.meta.main) {
  await runCollector();
}
