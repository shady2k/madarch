# Catalog concept IDs and their prefixes

Status: implemented (ALX-3995). The registry lives in `catalog/catalog.yaml` under `catalog.concept-prefixes`, and
`bun run check` (through `bun run check:catalog`) holds the starter set and the templates to it.
`bun run check:concept-ids` holds the retired prefix out of the catalogue and the reviewed old-to-new map
(`docs/system/catalog-concept-ids-map.md`) complete.

## The convention

Every kind of the entity catalog declares one canonical concept ID (`id:`): one concept has one kind, wherever the
kind's name is used (decision 0033, item 9). A canonical concept ID is written `<prefix>.<name>`, where the prefix is
the word before the first dot: `c4` in `c4.container`, `local` in `local.product`.

A prefix is not decoration. It says whose vocabulary the concept belongs to and where its meaning comes from, so the
catalog now declares every prefix it uses in one place, with what the prefix means and who defines the concepts under
it. The kind's name and its concept ID stay separate: the kind is named by the manifest's `kinds:` key (`code.service`),
that name is what its page and its graph vertex are called, and the concept ID (`c4.container`, `local.product`) only
ever states identity.

## Source of definition versus supporting references

Each registry entry separates two things that the kinds' `sources:` lists had mixed:

- **the source of definition** (`source:`) — the standard whose words the concepts under the prefix mean. An entry
  whose authority declares `source-required: true` must name it, and the reader refuses the catalog if it does not.
  This is what makes `org` a W3C ORG prefix and not "whatever a few kinds cite".
- **supporting references** (`references:` on the entry, and every kind's own `sources:`) — addresses that explain,
  inspire or corroborate a concept without defining it. `local.product` cites arc42 and Backstage because those
  texts shape what the product card says; neither defines the concept, because `local` is the product's own
  vocabulary.

An authority (the registry's `catalog.concept-authorities`) says which of the two applies to a prefix:

| Authority | What it says | `source-required` |
| --- | --- | --- |
| `local` | The product defines the concepts itself; the sources a kind cites are supporting references. | false |
| `external` | One external standard defines every concept of the prefix; the entry names it. | true |
| `mixed` | More than one standard, or a local extension of one, defines the concepts; the entry names the primary source and the rest as supporting references. | true |

## The registry

All 67 prefixes the starter catalog's 507 kind declarations and the extracted-glossary template's own
declaration use. The table is generated from `catalog/catalog.yaml`; that file is the machine-readable source, this
page is its explanation.

| Prefix | Authority | Meaning | Source of definition | Supporting references |
| --- | --- | --- | --- | --- |
| `act` | external | Accessibility rules as the W3C ACT Rules Format states them. | <https://www.w3.org/TR/act-rules-format/> | — |
| `alertmanager` | external | Alert rules, routes, groups and receivers of Prometheus' alerting configuration. | <https://prometheus.io/docs/alerting/latest/configuration/> | — |
| `arc42` | external | The sections, views and quality forms of the arc42 template. | <https://arc42.org/overview> | — |
| `archimate` | external | The motivation, strategy and capability elements ArchiMate 3.2 states. | <https://pubs.opengroup.org/architecture/archimate32-doc/> | <https://www.omg.org/spec/BMM/><br><https://arc42.org/overview> |
| `asvs` | external | Security controls as OWASP ASVS states them. | <https://github.com/OWASP/ASVS/tree/master/5.0/en> | — |
| `backstage` | external | Domains as Backstage's software catalog system model states them. | <https://backstage.io/docs/features/software-catalog/system-model> | — |
| `bpmn` | external | The processes, events and gateways of BPMN 2.0. | <https://www.omg.org/spec/BPMN/> | — |
| `c4` | external | The elements of the C4 model's abstractions and deployment diagrams. | <https://c4model.com/abstractions> | <https://c4model.com/abstractions/components><br><https://c4model.com/diagrams/deployment> |
| `cldr` | external | Locales as Unicode CLDR defines them. | <https://unicode.org/reports/tr35/> | — |
| `codeowners` | external | Code owners as GitHub's CODEOWNERS documentation states them. | <https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners> | — |
| `cwe` | external | Weaknesses as the Common Weakness Enumeration states them. | <https://cwe.mitre.org/about/new_to_cwe.html> | — |
| `cyclonedx` | external | The components, cryptographic assets and models a CycloneDX bill of materials records. | <https://cyclonedx.org/docs/1.6/json/> | <https://spdx.github.io/spdx-spec/v3.0.1/><br><https://spdx.github.io/spdx-spec/v3.0.1/model/AI/> |
| `dcat` | external | The datasets, distributions, services and records of the W3C DCAT vocabulary. | <https://www.w3.org/TR/vocab-dcat-3/> | — |
| `ddd` | external | Domain-driven design's building blocks as Eric Evans states them. | <https://www.domainlanguage.com/ddd/reference/> | — |
| `dqv` | external | Data-quality measurements as the W3C DQV vocabulary states them. | <https://www.w3.org/TR/vocab-dqv/> | — |
| `dtcg` | external | Design tokens, their sets and their groups as the Design Tokens Community Group format states them. | <https://www.designtokens.org/TR/2025.10/format/> | <https://www.designtokens.org/TR/2025.10/resolver/> |
| `earl` | external | Evaluation results as the W3C EARL 1.0 schema states them. | <https://www.w3.org/TR/EARL10-Schema/> | — |
| `focus` | external | Cost and usage records as the FinOps FOCUS specification states them. | <https://focus.finops.org/> | — |
| `gdpr` | external | The processing records, purposes, recipients and personal-data categories of the GDPR. | <https://gdpr-info.eu/art-30-gdpr/> | <https://gdpr-info.eu/art-4-gdpr/><br><https://gdpr-info.eu/art-5-gdpr/><br><https://gdpr-info.eu/art-7-gdpr/><br><https://gdpr-info.eu/art-9-gdpr/><br><https://w3c.github.io/dpv/2.0/dpv/> |
| `graphql` | external | Schema types and operations as the GraphQL specification states them. | <https://spec.graphql.org/> | — |
| `helm` | external | Releases and charts as Helm's documentation states them. | <https://helm.sh/docs/topics/charts/> | — |
| `in-toto` | external | Attestations and their statements as in-toto states them. | <https://github.com/in-toto/attestation/blob/main/spec/README.md> | — |
| `iso15408` | external | Security targets and protection profiles as ISO/IEC 15408 states them. | <https://www.iso.org/standard/72891.html> | — |
| `iso25010` | external | Quality characteristics as ISO/IEC 25010 states them. | <https://committee.iso.org/standard/78176.html> | — |
| `iso29148` | external | Requirements and their specifications as ISO/IEC/IEEE 29148 states them. | <https://standards.ieee.org/ieee/29148/6937/> | — |
| `iso42010` | external | Architecture descriptions and views as ISO/IEC/IEEE 42010 states them. | <https://www.iso.org/standard/74393.html> | — |
| `istqb` | external | The vocabulary of software testing the ISTQB glossary states. | <https://glossary.istqb.org/en_US/> | — |
| `json-schema` | external | JSON Schema documents as the JSON Schema specification states them. | <https://json-schema.org/specification> | — |
| `kubernetes` | external | The objects of a Kubernetes cluster as its API reference states them. | <https://kubernetes.io/docs/reference/kubernetes-api/> | — |
| `local` | local | Concepts the product's own catalogue declares: the artefacts and entities a team keeps while it shapes, builds, runs and retires the product, grouped by the catalogue's areas rather than by the id's second segment. A kind's sources are the ideas that inspired the form, not the definition. | — | <https://github.com/shady2k/madarch/blob/main/docs/decisions/0033-one-workflow-by-entity-kinds.md><br><https://github.com/shady2k/madarch/blob/main/docs/vision/architecture-talk-2026-11-01.md> |
| `madr` | external | Decision drivers and considered options as MADR records them. | <https://adr.github.io/madr/> | — |
| `manifest` | local | The declaration forms of the product's own manifest: its kinds, link types, workflows and the parts of an entity's declaration. A kind's sources are the ideas that inspired the form, not the definition. | — | <https://github.com/shady2k/madarch/blob/main/docs/decisions/0021-product-repository-contract.md><br><https://doc.anytype.io/anytype/organize/properties> |
| `mlmd` | mixed | Training runs as machine-learning metadata models record them; ML Metadata and MLflow are the two the catalog read. | <https://www.tensorflow.org/tfx/ml_metadata/api_docs/python/mlmd> | <https://mlflow.org/docs/latest/index.html> |
| `nist-ai-rmf` | external | AI systems and AI risks as the NIST AI Risk Management Framework states them. | <https://www.nist.gov/itl/ai-risk-management-framework> | — |
| `nist800-218` | external | Secure development practices as the NIST SSDF (SP 800-218) states them. | <https://csrc.nist.gov/projects/ssdf> | — |
| `nist800-34` | external | Contingency planning, backup and recovery as NIST SP 800-34 Rev. 1 states them. | <https://csrc.nist.gov/pubs/sp/800/34/r1/upd1/final> | — |
| `nist800-88` | external | Data destruction as NIST SP 800-88 Rev. 1 states it. | <https://csrc.nist.gov/pubs/sp/800/88/r1/final> | — |
| `openapi` | external | Webhooks and operations as the OpenAPI 3.1 specification states them. | <https://spec.openapis.org/oas/v3.1.1.html> | — |
| `openfeature` | external | The flag evaluation vocabulary of the OpenFeature specification. | <https://openfeature.dev/specification/glossary> | — |
| `opengitops` | external | Applications, sources and reconciliations as the OpenGitOps principles and vocabulary state them. | <https://opengitops.dev/> | — |
| `openlineage` | external | Datasets, jobs and runs as the OpenLineage object model states them. | <https://openlineage.io/docs/spec/object-model> | — |
| `openssf` | external | Scorecard checks of the OpenSSF Scorecard. | <https://github.com/ossf/scorecard/blob/main/docs/checks.md> | — |
| `openvex` | external | Vulnerability statements as the OpenVEX specification states them. | <https://github.com/openvex/spec/blob/main/OPENVEX-SPEC.md> | — |
| `org` | mixed | Organisations, their units, people, memberships, roles and permissions; the W3C ORG ontology names most, and a person and a permission come from Backstage and NIST RBAC. | <https://www.w3.org/TR/vocab-org/> | <https://backstage.io/docs/features/software-catalog/well-known-relations><br><https://csrc.nist.gov/projects/role-based-access-control> |
| `oscal` | external | The layers and models of the NIST OSCAL. | <https://pages.nist.gov/OSCAL/learn/concepts/layer/> | — |
| `osv` | external | Vulnerabilities as the OSV schema states them. | <https://ossf.github.io/osv-schema/> | <https://spdx.github.io/spdx-spec/v3.0.1/model/Security/Classes/Vulnerability/> |
| `otel` | external | OpenTelemetry's semantic conventions for changes and CI/CD, and the signals it names. | <https://opentelemetry.io/docs/specs/semconv/registry/attributes/cicd/> | <https://opentelemetry.io/docs/specs/semconv/registry/attributes/vcs/><br><https://opentelemetry.io/docs/concepts/signals/><br><https://dora.dev/guides/dora-metrics/> |
| `owasp` | external | Threat models, threats and mitigations as OWASP's threat modelling guidance frames them. | <https://community.owasp.org/Threat_Modeling> | — |
| `pact` | external | Consumer contracts and provider verification as Pact defines them. | <https://docs.pact.io/> | — |
| `prometheus` | external | Alert rules of the Prometheus configuration. | <https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/> | — |
| `protobuf` | external | Services and methods as Protocol Buffers declare them. | <https://protobuf.dev/reference/protobuf/proto3-spec/> | — |
| `sacm` | external | The assurance case elements of the OMG SACM. | <https://www.omg.org/spec/SACM/> | — |
| `sarif` | external | Scan results and suppressions as SARIF 2.1.0 states them. | <https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html> | — |
| `scim` | external | Directories, accounts and groups as SCIM 2.0 (RFC 7644) states them. | <https://www.rfc-editor.org/rfc/rfc7644.html> | — |
| `scrum` | external | The commitments, events and accountabilities of the Scrum Guide. | <https://scrumguides.org/scrum-guide.html> | — |
| `slsa` | external | Build provenance as the SLSA v1.0 specification states it. | <https://slsa.dev/spec/v1.0/provenance> | — |
| `spdx` | external | Files, packages and licences as the SPDX specification models them. | <https://spdx.github.io/spdx-spec/v3.0.1/model/Software/Classes/Package/> | <https://spdx.github.io/spdx-spec/v3.0.1/model/Software/Classes/File/><br><https://spdx.github.io/spdx-spec/v3.0.1/model/Licensing/> |
| `sre` | external | The service-level and incident vocabulary of Google's SRE book and workbook. | <https://sre.google/sre-book/service-level-objectives/> | <https://sre.google/workbook/implementing-slos/><br><https://sre.google/workbook/postmortem-culture/> |
| `stix` | external | Threat intelligence and indicators as STIX 2.1 states them. | <https://docs.oasis-open.org/cti/stix/v2.1/stix-v2.1.html> | — |
| `storybook` | external | Stories and UI components as Storybook's Component Story Format declares them. | <https://storybook.js.org/docs/api/csf> | — |
| `stride` | external | Threats in the STRIDE categories. | <https://community.owasp.org/Threat_Modeling> | — |
| `terraform` | external | The resources, modules, providers, variables and state of the Terraform language. | <https://developer.hashicorp.com/terraform/language/resources> | <https://developer.hashicorp.com/terraform/language/state><br><https://developer.hashicorp.com/terraform/language/modules><br><https://developer.hashicorp.com/terraform/language/values/variables><br><https://developer.hashicorp.com/terraform/language/providers> |
| `uml` | external | UML 2.5's behaviour and structure diagram elements. | <https://www.omg.org/spec/UML/> | — |
| `unicode-mf2` | external | Messages and their placeholders as Unicode MessageFormat 2 states them. | <https://messageformat.unicode.org/> | — |
| `wcag` | external | Accessibility success criteria as WCAG 2.2 numbers them. | <https://www.w3.org/TR/WCAG22/> | — |
| `x509` | external | Certificates as RFC 5280 states them. | <https://www.rfc-editor.org/rfc/rfc5280.html> | — |
| `xliff` | external | Translation files as XLIFF 2.1 states them. | <https://docs.oasis-open.org/xliff/xliff-core/v2.1/os/xliff-core-v2.1-os.html> | — |

## The intended local grouping

Two prefixes are the product's own, and the registry now says so explicitly instead of leaving it to be inferred from
the kinds' citations:

- **`local.*`** — 252 kinds across the catalog's 26 areas. This is the product's own entity vocabulary: the
  artefacts and entities a team keeps while it shapes, builds, runs and retires a product. It is one prefix for one
  local vocabulary, **not** a taxonomy of practices: the area a kind belongs to is the declaration's `group` (the
  `<area>/<subgroup>/` folder it stands in), never the second segment of its ID. `local.product` is the product card,
  `local.merge` is a merge, `local.evidence` is the evidence of an acceptance — they share a namespace, not a subject.
  It was `practice.*` before the rename of 2026-12-13: the prefix now says the one thing the registry is about — whose
  words define the concept — so `local` stands beside `system` (the engine's protected root) and beside the standards
  a prefix like `c4` or `wcag` names.
- **`manifest.*`** — the declaration forms of the product's own manifest: its kinds, link types, workflows and the
  parts of an entity's declaration. Their `sources:` cite Anytype, Jira, OpenTelemetry/OpenAI tracing and madarch's own
  decisions as inspiration; the product defines the forms.

`org.*` is the one `mixed` prefix worth naming: four of its six concepts come from the W3C ORG ontology, `org.person`
is shaped by Backstage's software-catalog relations, and `org.permission` by NIST RBAC. The registry names W3C ORG as
the primary source and the other two as supporting references, so neither hides as if it were the definition.

### The product card is `local.product`, and `system.product` is the graph root

The two are distinct and stay distinct:

- the **product card** is the catalogue kind named `product`, whose canonical concept ID is `local.product` —
  declared in `catalog/strategy/product/product.yaml`, shown as a page, and the concept a reader means by "product";
- **`system.product`** is the graph's protected root kind (`src/graph/manifest-contract.ts`, decision 0039), the
  vertex every kind derives from. No catalogue kind declares `system.product` as its concept ID, and the catalogue
  page lists the protected kinds beside the catalogue kinds, not among them.

## The check

`catalogFindings` (`src/knowledge/catalog.ts`) now refuses, with the file, the line and the kind:

- a canonical concept ID whose prefix `catalog.concept-prefixes` does not declare;
- the two kinds of one canonical concept ID (unchanged from before);
- an entry the registry cannot read: an unknown field, a missing meaning, an authority the catalog does not declare, a
  missing source where its authority requires one, or a reference that is not an http(s) address.

One defect is one problem, and every problem names the line the reader can act on: a field the entry leaves out is
reported at the entry's own line, never at the top of the file. A prefix naming an authority the manifest never writes
is reported once, however many prefixes name it, and a prefix naming an authority the manifest writes and the reader
refuses carries no problem of its own — that authority's finding already names the defect. A registry declared and left
empty (`concept-prefixes: {}`) is refused rather than read as a decision to check nothing: a catalog with no such
convention leaves the field out.

The engine hardcodes no prefix, no authority and no standard: the words `local`, `external` and `mixed` are the
catalog's own declaration, and a product that declares its own authority word is read the same way.

**Existing products are not refused.** A manifest that declares `catalog:` without a registry keeps exactly the
reading it had: the reader validates only what the manifest declares. The starter set, the `everything` and
`extracted-glossary` templates, and every product made from them after this change carry the registry in their own
`madarch/catalog.yaml`, so the check applies to them. A product made before the change gains the check when its
manifest gains the registry (copy `concept-authorities` and `concept-prefixes` from `catalog/catalog.yaml`, or start a
new product from the current template).

## Renames: the reviewed old-to-new map

**Applied on 2026-12-13: `practice.*` became `local.*`.** Every canonical concept ID whose prefix was `practice` now
begins with `local`, and nothing else moved: the name after the first dot is the same on both sides, so
`practice.product` is now `local.product` and `practice.glossary-term` is now `local.glossary-term`. The owner rejected
`practice` because it names the prefix by the subject matter of a few kinds rather than by where the definition comes
from, which is what the registry states: `local` says the product's own catalogue defines the concept, as `system` says
the engine does and `c4` says the C4 model does.

The whole map — 252 concept IDs, in code-point order — is `docs/system/catalog-concept-ids-map.md`, so a reader can
check one line at a time. Nothing was replaced mechanically: every `id:` declaration was rewritten, the registry entry
was renamed rather than duplicated, and `git grep 'practice\.' catalog/` answers nothing.

The rename touched no graph key. An entity is keyed by its kind's name and its natural key
(`src/graph/manifest-publication.ts`), and the concept ID lives only in the declaration the manifest publishes as
`values.declaration`. Kind names, field names, instance keys, page addresses and edges are the same before and after,
so no instance, page or history entry was rewritten. A product made before the rename carries the old IDs in its own
`madarch/catalog.yaml` until that copy is replaced, and it keeps reading: the engine holds no concept ID of its own.

The readings this change corrects:

| Reading before | What the registry says now |
| --- | --- |
| `practice.*` looked like a taxonomy of engineering practices. | `local.*` is the product's own entity vocabulary; the area is the declaration's `group`. |
| `manifest.*` looked external because its kinds cite Anytype and Jira. | It is local; those citations are supporting references. |
| `org.person` and `org.permission` cited Backstage and NIST RBAC, so `org` looked like it had no single source. | `org` is `mixed`, with W3C ORG primary and both others named as references. |
| `practice.product` looked like it might be the graph root. | It is the product card; `system.product` is the engine's protected root, and no catalogue kind declares it. |

## The gate

`bun run check:concept-ids` (`scripts/check-concept-ids.ts`) runs inside `bun run check` and refuses, naming the file
and the line:

- a concept ID that still begins with `practice`;
- a map row that is not one rename of that prefix with the name after the dot kept, an old or a new ID named twice, or
  a row out of code-point order;
- a new ID the map names and the catalogue does not declare, an old ID the catalogue still declares, and a `local.*`
  ID the map does not name — so a local concept added later is a reviewed row, not an unreviewed prefix;
- a registry that declares no `local` prefix, declares it under another authority, or still declares `practice`.

## Adding a prefix

1. Add the entry under `catalog.concept-prefixes` in `catalog/catalog.yaml`: `meaning`, `authority`, and `source` when
   the authority requires it (with `references` for the addresses that support it without defining it).
2. Use it in a kind's `id:`. A prefix may be declared before its first kind, as a group may.
3. Run `bun run check:catalog` — it names the kind and the line of anything it refuses.
