import type { ServiceToken } from "@madarch/plugin-api";
import type { UiFramework, UiSlots } from "./runtime.ts";
import type { UiPageDefinition, UiObjectExtension } from "./page.ts";

type DataFormat = Readonly<{ format: string; version: string }>;
type UiSlot = keyof UiSlots;
type RenderMetadata =
  | { readonly framework?: UiFramework; readonly renders?: never }
  | { readonly framework: "react"; readonly renders: DataFormat };

export type UiModule = { readonly version: string } & (
  | ObjectExtensionSlot
  | {
      readonly slot: "renderer";
      readonly formats: readonly string[];
      readonly entry: string;
      readonly renders?: never;
    }
  | ({ readonly slot: "component"; readonly componentId: string; readonly entry: string } & RenderMetadata)
  | {
      readonly slot: "page";
      readonly pageId: string;
      readonly page: UiPageDefinition;
      readonly entry?: string;
      readonly framework?: UiFramework;
      readonly renders?: never;
    }
  | {
      readonly slot: "theme";
      readonly themeId: string;
      readonly css?: string;
      readonly stylesheets?: Readonly<Record<string, string>>;
      readonly fonts?: Readonly<Record<string, Blob>>;
      readonly entry?: string;
      readonly renders?: never;
    }
);

export type UiToken = ServiceToken<UiModule | readonly UiModule[]>;

type ObjectExtensionSlot = {
  readonly slot: "object-extension";
  readonly version: string;
  readonly extensionId: string;
  readonly extension: UiObjectExtension;
  readonly entry?: never;
  readonly renders?: never;
};

export type UiContribution =
  | (AssetContribution & { readonly slot: "component" } & RenderMetadata)
  | (AssetContribution & {
      readonly slot: Exclude<UiSlot, "object-extension" | "component">;
      readonly framework?: UiFramework;
      readonly renders?: never;
    })
  | (ObjectExtensionSlot & {
      readonly url?: never;
      readonly componentId?: never;
      readonly pageId?: never;
      readonly themeId?: never;
      readonly formats?: never;
      readonly page?: never;
      readonly framework?: never;
    });

interface AssetContribution {
  readonly version: string;
  readonly url: string;
  readonly runtimeUrl?: string;
  readonly formats?: readonly string[];
  readonly componentId?: string;
  readonly pageId?: string;
  readonly page?: UiPageDefinition;
  readonly themeId?: string;
}
