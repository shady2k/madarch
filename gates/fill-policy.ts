const CF = "packages/contracts/fill";
const [PF, FR, FM, FD] = [
  "plugins/platform/fill",
  "plugins/fill/repo",
  "plugins/fill/markdown",
  "plugins/fill/db-schema",
];
const CF_S =
  "FillMode,FillCoverage,FillSource,FillEvidence,FillBudget,FillScope,FillNodeFact,FillEdgeFact,FillFact,FillProblem,FillFactBatch,FillProducerInput,FillProducerContext,FillProducer,FillProducerDescriptor,FillPlanStep,FillPlan,FillProducerReport,FillRunInput,FillRunReport,FillStatus,FillService,fill";
const FILL_BUILTINS = new Set(["node:fs", "node:path", "node:crypto", "node:child_process"]);
const FILL_EXTRACTOR_DIRS = new Set([FR, FM, FD]);

export const FILL_APP_INT = `${PF},${FR},${FM},${FD}`;

export const isFillBuiltinAllowed = (dir: string, spec: string): boolean =>
  FILL_EXTRACTOR_DIRS.has(dir) && FILL_BUILTINS.has(spec);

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
