const CF = "packages/contracts/fill";
const CA = "packages/contracts/ai";
const [PF, FR, FM, FD] = [
  "plugins/platform/fill",
  "plugins/fill/repo",
  "plugins/fill/markdown",
  "plugins/fill/db-schema",
];
const FA = "plugins/fill/agent";
const CF_S =
  "FillMode,FillCoverage,FillOutcome,FillSource,FillEvidence,FillBudget,FillScope,FillOwnerRef,FillEntityIntent,FillRelationIntent,FillIntent,FillProblem,FillBatch,FillProducerInput,FillProducerContext,FillProducer,FillAgentCitation,FillAgentFact,FillAgentProposal,FillAgentTask,FillAgentParseResult,FillAgentProducer,FillProducerDescriptor,FillPlanStep,FillPlan,FillProducerReport,FillRunInput,FillRunReport,FillStatus,FillService,fill";
const FILL_BUILTINS = new Set(["node:fs", "node:path", "node:crypto", "node:child_process"]);
const FILL_EXTRACTOR_DIRS = new Set([FR, FM, FD]);

export const FILL_APP_INT = `${PF},${FR},${FM},${FD},${FA}`;

export const isFillBuiltinAllowed = (dir: string, spec: string): boolean =>
  FILL_EXTRACTOR_DIRS.has(dir) && FILL_BUILTINS.has(spec);

export function fillPluginSpecs(api: string, co: string, typeOnly: Readonly<{ typeOnlyInternal: boolean }>) {
  return [
    [CF, "@madarch/contract-fill", CF_S, api, {}, typeOnly],
    [PF, "@madarch/plugin-fill", "createFill", `${api},${CF},${co},${CA}`, {}],
    [FR, "@madarch/plugin-fill-repo", "fillRepo,createFillRepo", `${api},${CF}`, {}],
    [FM, "@madarch/plugin-fill-markdown", "fillMarkdown,createFillMarkdown", `${api},${CF}`, {}],
    [FD, "@madarch/plugin-fill-db-schema", "fillDbSchema,createFillDbSchema", `${api},${CF}`, {}],
    [FA, "@madarch/plugin-fill-agent", "fillAgent,createFillAgent", `${api},${CF}`, {}],
  ] as const;
}
