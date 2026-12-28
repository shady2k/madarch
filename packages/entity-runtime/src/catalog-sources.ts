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
  "w3c.org.2014": {
    publisher: "W3C",
    document: "The Organization Ontology",
    version: "2014-01-16",
    locator: "org:Role",
    url: "https://www.w3.org/TR/vocab-org/#class-role",
    kind: "adapted",
  },
  "istqb.glossary.user-story": {
    publisher: "ISTQB",
    document: "ISTQB Glossary",
    version: "Online edition",
    locator: "User story",
    url: "https://glossary.istqb.org/en_US/term/user-story",
    kind: "adapted",
  },
  "istqb.glossary.acceptance-criteria": {
    publisher: "ISTQB",
    document: "ISTQB Glossary",
    version: "Online edition",
    locator: "Acceptance criteria",
    url: "https://glossary.istqb.org/en_US/term/acceptance-criteria",
    kind: "adapted",
  },
  "nngroup.persona": {
    publisher: "Nielsen Norman Group",
    document: "Persona",
    version: "Online edition",
    locator: "Persona",
    url: "https://www.nngroup.com/articles/persona/",
    kind: "adapted",
  },
  "nngroup.usability-testing": {
    publisher: "Nielsen Norman Group",
    document: "Usability Testing 101",
    version: "Online edition",
    locator: "Usability testing",
    url: "https://www.nngroup.com/articles/usability-testing-101/",
    kind: "adapted",
  },
  "scrum.guide.2020": {
    publisher: "Ken Schwaber and Jeff Sutherland",
    document: "The Scrum Guide",
    version: "2020-11",
    locator: "Sprint Backlog",
    url: "https://scrumguides.org/scrum-guide.html",
    kind: "adapted",
  },
  "atlassian.jira-work-item": {
    publisher: "Atlassian",
    document: "Create a work item and a subtask",
    version: "Online edition",
    locator: "Jira Cloud documentation",
    url: "https://support.atlassian.com/jira-software-cloud/docs/create-a-work-item-and-a-subtask/",
    kind: "adapted",
  },
  "atlassian.jira-epic": {
    publisher: "Atlassian",
    document: "What is an epic?",
    version: "Online edition",
    locator: "Jira Cloud documentation",
    url: "https://support.atlassian.com/jira-software-cloud/docs/what-is-an-epic/",
    kind: "adapted",
  },
  "cucumber.gherkin": {
    publisher: "Cucumber",
    document: "Gherkin Reference",
    version: "Online edition",
    locator: "Feature",
    url: "https://cucumber.io/docs/gherkin/reference/",
    kind: "adapted",
  },
  "istqb.glossary.test-case": {
    publisher: "ISTQB",
    document: "ISTQB Glossary",
    version: "Online edition",
    locator: "Test case",
    url: "https://glossary.istqb.org/en_US/term/test-case",
    kind: "adapted",
  },
  "istqb.glossary.test-result": {
    publisher: "ISTQB",
    document: "ISTQB Glossary",
    version: "Online edition",
    locator: "Test result",
    url: "https://glossary.istqb.org/en_US/term/test-result",
    kind: "adapted",
  },
  "istqb.glossary.defect": {
    publisher: "ISTQB",
    document: "ISTQB Glossary",
    version: "Online edition",
    locator: "Defect",
    url: "https://glossary.istqb.org/en_US/term/defect",
    kind: "adapted",
  },
  "omg.uml.2.5.1.state-machines": {
    publisher: "OMG",
    document: "Unified Modeling Language",
    version: "2.5.1",
    locator: "Chapter 14 — StateMachines",
    url: "https://www.omg.org/spec/UML/2.5.1",
    kind: "adapted",
  },
  "omg.uml.2.5.1.events": {
    publisher: "OMG",
    document: "Unified Modeling Language",
    version: "2.5.1",
    locator: "Chapter 13 — CommonBehavior, Events",
    url: "https://www.omg.org/spec/UML/2.5.1",
    kind: "adapted",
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
  "opentelemetry.vcs-attributes": {
    publisher: "OpenTelemetry",
    document: "Semantic Conventions",
    version: "Online edition",
    locator: "Version control system attributes",
    url: "https://opentelemetry.io/docs/specs/semconv/registry/attributes/vcs/",
    kind: "adapted",
  },
  "spdx.3.0.1.model": {
    publisher: "SPDX",
    document: "SPDX Specification",
    version: "3.0.1",
    locator: "Model",
    url: "https://spdx.github.io/spdx-spec/v3.0.1/model/",
    kind: "adapted",
  },
  "spdx.3.0.1.file": {
    publisher: "SPDX",
    document: "SPDX Specification",
    version: "3.0.1",
    locator: "Software / File",
    url: "https://spdx.github.io/spdx-spec/v3.0.1/model/Software/Classes/File/",
    kind: "adapted",
  },
  "c4.abstractions": {
    publisher: "C4 model",
    document: "The C4 model for visualising software architecture",
    version: "Online edition",
    locator: "Abstractions",
    url: "https://c4model.com/abstractions",
    kind: "adapted",
  },
  "arc42.runtime-view": {
    publisher: "arc42",
    document: "arc42 Architecture Communication Template",
    version: "9.1.3",
    locator: "Runtime View",
    url: "https://docs.arc42.org/section-6/",
    kind: "adapted",
  },
  "arc42.crosscutting-concepts": {
    publisher: "arc42",
    document: "arc42 Architecture Communication Template",
    version: "9.1.3",
    locator: "Crosscutting Concepts",
    url: "https://docs.arc42.org/section-8/",
    kind: "adapted",
  },
  "c4.deployment-node": {
    publisher: "C4 model",
    document: "The C4 model for visualising software architecture",
    version: "Online edition",
    locator: "Deployment diagram / Deployment node",
    url: "https://c4model.com/diagrams/deployment",
    kind: "adapted",
  },
} as const satisfies Readonly<Record<string, CatalogSource>>;

export type CatalogSourceId = keyof typeof catalogSources;

export function describeCatalogSources(sources: readonly CatalogSourceId[] = []) {
  return sources.map((id) => ({ id, ...catalogSources[id] }));
}
