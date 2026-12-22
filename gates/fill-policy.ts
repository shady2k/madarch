const CS = "packages/contracts/source";
const SG = "plugins/source/git";
const SW = "plugins/source/worktree";
const CF = "packages/contracts/fill";
const FP = "packages/fill-plan";
const FP_S =
  "ExecResult,AnyProducer,sortProducers,describeProducer,selectProducers,buildPlan,splitIntents,resolveFillOutcome,WriteTracker,makeTracker,noteProblem,recordWriteOutcome,buildProducerReport,failProducerResult,createRunAcc,recordExecResult,buildRunReport,addUsage";
const CA = "packages/contracts/ai";
const [PF, FR, FM, FD] = [
  "plugins/platform/fill",
  "plugins/fill/repo",
  "plugins/fill/markdown",
  "plugins/fill/db-schema",
];
const EX = "plugins/platform/source-excerpt";
const FA = "plugins/fill/agent";
const CF_S =
  "FillMode,FillCoverage,FillOutcome,FillSource,FillEvidence,FillBudget,FillScope,FillOwnerRef,FillEntityIntent,FillRelationIntent,FillIntent,FillProblem,FillBatch,FillProducerInput,FillProducerContext,FillProducer,FillAgentCitation,FillAgentFact,FillAgentProposal,FillAgentTask,FillAgentParseResult,FillAgentProducer,FillProducerDescriptor,FillPlanStep,FillPlan,FillProducerReport,FillRunInput,FillRunReport,FillStatus,FillService,fill,fillReportStatus";
const digestModules = new Set([`${FR}/src/git.ts`, `${FD}/src/files.ts`]);

export const FILL_APP_INT = `${PF},${EX},${FR},${FM},${FD},${FA},${CF},${CS},${SG},${SW}`;

export const isFillDigestBuiltin = (file: string, spec: string): boolean =>
  digestModules.has(file) && spec === "node:crypto";

export const isSourceBuiltinAllowed = (file: string, spec: string): boolean =>
  (file === `${SG}/src/index.ts` && spec === "node:path") ||
  (file === `${SG}/src/git-io.ts` && spec === "node:child_process") ||
  (file === `${SG}/src/blobs.ts` && spec === "node:crypto") ||
  (file === `${SW}/src/index.ts` && ["node:fs", "node:crypto", "node:path"].includes(spec));

export function fillPluginSpecs(api: string, co: string, typeOnly: Readonly<{ typeOnlyInternal: boolean }>) {
  return [
    [
      CS,
      "@madarch/contract-source",
      "SourceFile,SourceCommit,SourceSnapshot,SourceSelection,SourceProvider,gitSource,worktreeSource,includesSourcePath,sourceInput,sourcePathForConsumer,sourceLineRange,evidenceLines",
      api,
      {},
      typeOnly,
    ],
    [SG, "@madarch/plugin-source-git", "createGitSource", `${api},${CS}`, {}],
    [SW, "@madarch/plugin-source-worktree", "createWorktreeSource", `${api},${CS}`, {}],
    [CF, "@madarch/contract-fill", CF_S, `${api},${CS}`, {}, typeOnly],
    [EX, "@madarch/plugin-source-excerpt", "createSourceExcerpt", `${api},${co},${CS}`, {}],
    [FP, "@madarch/fill-plan", FP_S, CF, {}, typeOnly],
    [PF, "@madarch/plugin-fill", "createFill", `${api},${CF},${FP},${co},${CA},${CS}`, {}],
    [FR, "@madarch/plugin-fill-repo", "fillRepo,createFillRepo", `${api},${CF},${CS}`, {}],
    [FM, "@madarch/plugin-fill-markdown", "fillMarkdown,createFillMarkdown", `${api},${CF},${CS}`, {}],
    [FD, "@madarch/plugin-fill-db-schema", "fillDbSchema,createFillDbSchema", `${api},${CF},${CS}`, {}],
    [FA, "@madarch/plugin-fill-agent", "fillAgent,createFillAgent", `${api},${CF}`, {}],
  ] as const;
}
