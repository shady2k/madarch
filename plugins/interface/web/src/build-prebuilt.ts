import { buildRuntimeBlob } from "./platform-assets.ts";
import {
  flattenSlotEntries,
  nativeEntryPath,
  uiModuleId,
  type IdentifiedUiModule,
  type PrebuiltModuleRef,
  type PrebuiltUiAssets,
  type UiSlotValue,
} from "./prebuilt-assets.ts";
import { bundle, bundleStyleSource } from "./ui-assets.ts";

interface BuildPrebuiltOptions {
  readonly shellEntry: string;
  readonly localizationEntry?: string;
}

async function bundleEntryText(entry: string): Promise<string> {
  return (await bundle(entry)).text();
}

async function collectModuleBundles(items: readonly IdentifiedUiModule[]) {
  const modules: string[] = [];
  const byPath = new Map<string, number>();
  const byKey: Record<string, PrebuiltModuleRef> = {};
  const styles: Record<string, string> = {};
  for (const item of items) {
    if (item.module.slot === "theme" || !item.module.entry) continue;
    const entry = nativeEntryPath(item.module.entry);
    let index = byPath.get(entry);
    if (index === undefined) {
      index = modules.length;
      byPath.set(entry, index);
      modules.push(await bundleEntryText(entry));
    }
    byKey[item.key] = { index, slot: item.module.slot, id: uiModuleId(item.module) };
    if (item.module.slot === "renderer") styles[item.key] = await bundleStyleSource(entry).catch(() => "");
  }
  return { modules, byKey, styles };
}

export async function buildPrebuiltUiAssets(
  sources: readonly UiSlotValue[],
  options: BuildPrebuiltOptions,
): Promise<PrebuiltUiAssets> {
  const [shell, platformRuntime, localization, collected] = await Promise.all([
    bundleEntryText(options.shellEntry),
    buildRuntimeBlob().then((blob) => blob.text()),
    options.localizationEntry ? bundleEntryText(options.localizationEntry) : Promise.resolve(""),
    collectModuleBundles(flattenSlotEntries(sources)),
  ]);
  return { shell, platformRuntime, localization, ...collected };
}
