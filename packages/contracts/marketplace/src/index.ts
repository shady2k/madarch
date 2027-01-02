import { defineOperation } from "@madarch/contract-operations";
import { isJsonValue, type JsonValue } from "@madarch/contract-object";
import type { ExtensionDeclaration, ServiceToken } from "@madarch/plugin-api";

export interface ContractRef {
  readonly name: string;
  readonly version: string;
}

export interface DependentContracts {
  readonly id: string;
  readonly contracts: readonly ContractRef[];
}

export interface CatalogItem {
  readonly id: string;
  readonly packageName: string;
  readonly title: string;
  readonly description: string;
  readonly locales?: Readonly<Record<string, { readonly title?: string; readonly description?: string }>>;
  readonly kind: "template" | "plugin";
  readonly category: string;
  readonly source: string;
  readonly builtin: boolean;
  readonly plugins?: readonly string[];
  readonly provides?: readonly ContractRef[];
  readonly requires?: readonly ContractRef[];
  readonly optional?: readonly ContractRef[];
  readonly extensions?: readonly ExtensionDeclaration[];
  /** Hide service types from the ordinary entity directory. */
  readonly catalogService?: boolean;
}

/** Runtime-aware entry returned by workspace.plugins; marketplace.list remains the installation catalog. */
export interface WorkspacePlugin extends Omit<CatalogItem, "category"> {
  readonly category: "entities" | "fill-and-sources" | "interface-and-pages" | "platform-and-storage";
  readonly available: boolean;
  readonly enabled: boolean;
  readonly required: boolean;
  readonly requiredReason?: Readonly<{ en: string; ru: string }>;
  readonly enables: readonly string[];
  readonly dependents: readonly string[];
  /** Contract failures for each blocking dependent, so the UI can name the missing contract. */
  readonly dependentContracts?: readonly DependentContracts[];
}

export interface CatalogSnapshot {
  readonly templates: readonly CatalogItem[];
  readonly plugins: readonly CatalogItem[];
}

export interface MarketplaceCatalog {
  catalog(signal: AbortSignal): Promise<CatalogSnapshot>;
  builtin(): CatalogSnapshot;
}

export const marketplaceCatalog: ServiceToken<MarketplaceCatalog> = {
  name: "marketplace.catalog",
  version: "1.0.0",
  contract: { requiredMethods: ["catalog", "builtin"], controls: { catalog: { 0: "signal" } } },
};

export const marketplaceListOperation = defineOperation<
  { readonly kind?: "all" | "templates" | "plugins"; readonly source?: string },
  JsonValue | undefined
>("marketplace.list", (raw) => (isJsonValue(raw) ? raw : undefined));
