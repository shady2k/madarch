import type { UiContribution, UiModule } from "@madarch/contract-ui";

type ComponentAsset = Extract<UiContribution, { readonly slot: "component" }>;
type DataRendererMetadata = NonNullable<ComponentAsset["renders"]>;

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

export function rendererMetadata(
  item: Pick<ComponentAsset, "framework" | "renders">,
): { readonly framework: "react"; readonly renders: DataRendererMetadata } | undefined {
  if (item.framework !== "react" || !item.renders || typeof item.renders !== "object") return undefined;
  const { format, version } = item.renders;
  return nonEmpty(format) && nonEmpty(version) ? { framework: "react", renders: { format, version } } : undefined;
}

export function sameRenders(a?: DataRendererMetadata, b?: DataRendererMetadata): boolean {
  return a?.format === b?.format && a?.version === b?.version;
}

export function rendererKey(mod: UiModule): string {
  const metadata = mod.slot === "component" ? rendererMetadata(mod) : undefined;
  return metadata ? JSON.stringify(metadata.renders) : "";
}
