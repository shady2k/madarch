export interface CatalogSource {
  readonly publisher: string;
  readonly document: string;
  readonly version: string;
  readonly locator: string;
  readonly url: string;
  readonly kind: "defined" | "adapted";
  readonly internal?: true;
}

export const internalEntityCatalogSource = "madarch.internal.entity-catalog";

export const catalogSources = {
  [internalEntityCatalogSource]: {
    publisher: "madarch",
    document: "Entity Catalog Architecture (ADR)",
    version: "2026-12-28",
    locator: "Internal catalog types",
    url: "docs/entity-catalog-architecture.md#internal-catalog-types",
    kind: "defined",
    internal: true,
  },
} as const satisfies Readonly<Record<string, CatalogSource>>;

export type CatalogSourceId = keyof typeof catalogSources;
