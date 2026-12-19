const CF = "packages/contracts/fill";
const [PF, FR, FM, FD] = [
  "plugins/platform/fill",
  "plugins/fill/repo",
  "plugins/fill/markdown",
  "plugins/fill/db-schema",
];
const CF_S =
  "FillMode,FillCoverage,FillSource,FillEvidence,FillBudget,FillScope,FillNodeFact,FillEdgeFact,FillFact,FillProblem,FillFactBatch,FillProducerInput,FillProducerContext,FillProducer,FillProducerDescriptor,FillPlanStep,FillPlan,FillProducerReport,FillRunInput,FillRunReport,FillStatus,FillService,fill";
const ARCHIFY_BUILTINS = new Set(["node:fs", "node:path", "node:os", "node:child_process", "node:url"]);
const FILL_BUILTINS = new Set(["node:fs", "node:path", "node:crypto", "node:child_process"]);
const FILL_EXTRACTOR_DIRS = new Set([FR, FM, FD]);

export const VIEW_SPECS = [
  ["plugins/nav/sidebar", "@madarch/plugin-sidebar", "createSidebar,sidebarUi"],
  ["plugins/ui/space-switcher", "@madarch/plugin-space-switcher", "createSpaceSwitcher,spaceSwitcherUi"],
  ["plugins/ui/search", "@madarch/plugin-search", "createSearch,searchUi"],
  ["plugins/ui/tabs", "@madarch/plugin-tabs", "createTabs,tabsUi"],
  ["plugins/ui/provenance-badge", "@madarch/plugin-provenance-badge", "createProvenanceBadge,provenanceBadgeUi"],
  ["plugins/view/home", "@madarch/plugin-home", "createHome,homeUi"],
  ["plugins/view/collection", "@madarch/plugin-collection", "createCollection,collectionUi"],
  ["plugins/view/object-page", "@madarch/plugin-object-page", "createObjectPage,objectPageUi"],
  ["plugins/view/relations", "@madarch/plugin-relations", "createRelations,relationsUi"],
] as const;

export const FILL_APP_INT = `${PF},${FR},${FM},${FD}`;

export const isFillBuiltinAllowed = (dir: string, spec: string): boolean =>
  (dir === "plugins/renderer/archify" && ARCHIFY_BUILTINS.has(spec)) ||
  (FILL_EXTRACTOR_DIRS.has(dir) && FILL_BUILTINS.has(spec));

export function fillPluginSpecs(
  api: string,
  cg: string,
  co: string,
  typeOnly: Readonly<{ typeOnlyInternal: boolean }>,
) {
  return [
    [CF, "@madarch/contract-fill", CF_S, api, {}, typeOnly],
    [PF, "@madarch/plugin-fill", "fillOperations,createFill", `${api},${CF},${cg},${co}`, {}],
    [FR, "@madarch/plugin-fill-repo", "fillRepo,createFillRepo", `${api},${CF}`, {}],
    [FM, "@madarch/plugin-fill-markdown", "fillMarkdown,createFillMarkdown", `${api},${CF}`, {}],
    [FD, "@madarch/plugin-fill-db-schema", "fillDbSchema,createFillDbSchema", `${api},${CF}`, {}],
  ] as const;
}

export const RENDERER_SPECS = [
  [
    "plugins/renderer/markdown",
    "@madarch/plugin-markdown",
    "createMarkdown,markdownUi",
    "packages/contracts/ui",
    { dompurify: "3.3.3", marked: "16.4.1" },
  ],
  [
    "plugins/renderer/mermaid",
    "@madarch/plugin-mermaid",
    "createMermaid,createMermaidUi,mermaidUi",
    "packages/plugin-api,packages/contracts/renderer,packages/contracts/ui",
    { "@happy-dom/global-registrator": "20.14.5", dompurify: "3.3.3", mermaid: "12.0.0" },
  ],
  [
    "plugins/renderer/likec4",
    "@madarch/plugin-likec4",
    "createLikeC4",
    "packages/plugin-api,packages/contracts/renderer",
    { likec4: "1.59.4" },
  ],
  [
    "plugins/renderer/archify",
    "@madarch/plugin-archify",
    "createArchify",
    "packages/plugin-api,packages/contracts/renderer,packages/contracts/operations",
    {},
  ],
] as const;
