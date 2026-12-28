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
  "omg.uml.2.5.1": {
    publisher: "OMG",
    document: "Unified Modeling Language",
    version: "2.5.1",
    locator: "Chapter 18 — Use Cases",
    url: "https://www.omg.org/spec/UML/2.5.1",
    kind: "adapted",
  },
  "iso.29148.2018": {
    publisher: "ISO/IEC/IEEE",
    document: "Systems and software engineering — Life cycle processes — Requirements engineering",
    version: "2018 (edition 2)",
    locator: "Requirements engineering",
    url: "https://www.iso.org/standard/72089.html",
    kind: "adapted",
  },
  "w3c.prov-o.2013": {
    publisher: "W3C",
    document: "PROV-O: The PROV Ontology",
    version: "2013-04-30",
    locator: "hadPrimarySource",
    url: "https://www.w3.org/TR/prov-o/#hadPrimarySource",
    kind: "adapted",
  },
} as const satisfies Readonly<Record<string, CatalogSource>>;

export type CatalogSourceId = keyof typeof catalogSources;
