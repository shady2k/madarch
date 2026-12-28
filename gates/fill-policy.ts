const CS = "packages/contracts/source";
const SG = "plugins/source/git";
const SW = "plugins/source/worktree";
const CF = "packages/contracts/fill";
const FP = "packages/fill-plan";
const FP_S =
  "ExecResult,AnyProducer,DagPlanOptions,zeroCounters,sumCounters,describeProducer,selectProducers,checkAiRequirement,buildDagPlan,buildPlan,splitIntents,resolveFillOutcome,WriteTracker,makeTracker,noteProblem,recordWriteOutcome,buildProducerReport,failProducerResult,createRunAcc,recordExecResult,buildRunReport,addUsage";
const CA = "packages/contracts/ai";
const [PF, FR, FM, FD] = [
  "plugins/platform/fill",
  "plugins/fill/repo",
  "plugins/fill/markdown",
  "plugins/fill/db-schema",
];
const EX = "plugins/platform/source-excerpt";
const FS = "plugins/platform/file-source";
const FA = "plugins/fill/agent";
const CF_S =
  "FillCoverage,FillCapability,FillOutcome,FillPlanNodeReason,FillPlanNodeStatus,FillLogLevel,FillSource,FillEvidence,FillBudget,FillScope,FillOwnerRef,FillCounters,FillUsageByModel,FillUsage,FillSourceRevision,FillRunActions,FillEntityIntent,FillRelationIntent,FillIntent,FillProblem,FillBatch,FillProducerInput,FillProducerContext,FillProducer,FillAgentCitation,FillAgentFact,FillAgentProposal,FillAgentTask,FillAgentParseResult,FillAgentSessionInput,FillAgentSession,FillProducerDescriptor,FillPlanNode,FillPlanDiagnostic,FillAiBlock,FillPlan,FillLogEntry,FillPlanEvent,FillProducerReport,FillRunInput,FillRunReport,FillStatus,FillService,fill,requiresAiProducer,fillReportStatus";
const digestModules = new Set([`${FR}/src/git.ts`, `${FD}/src/files.ts`]);

export const FILL_APP_INT = `${PF},${EX},${FS},${FR},${FM},${FD},${FA},${CF},${CS},${SG},${SW}`;

export const isFillDigestBuiltin = (file: string, spec: string): boolean =>
  digestModules.has(file) && spec === "node:crypto";

const sourceBuiltins: Readonly<Record<string, readonly string[]>> = {
  [`${SG}/src/index.ts`]: ["node:path"],
  [`${SG}/src/connection.ts`]: ["node:fs/promises", "node:os", "node:path"],
  [`${SG}/src/git-io.ts`]: ["node:child_process"],
  [`${SG}/src/blobs.ts`]: ["node:crypto"],
  [`${SW}/src/index.ts`]: ["node:fs", "node:crypto", "node:path"],
};
export const isSourceBuiltinAllowed = (file: string, spec: string): boolean =>
  sourceBuiltins[file]?.includes(spec) === true;

export function fillPluginSpecs(api: string, co: string, typeOnly: Readonly<{ typeOnlyInternal: boolean }>) {
  return [
    [
      CS,
      "@madarch/contract-source",
      "SourceFile,SourceCommit,SourceSnapshot,SourceSelection,SourceProvider,SourceType,SourceInspection,SourceConnection,SourceConnector,gitSource,worktreeSource,includesSourcePath,sourceInput,sourcePathForConsumer,sourceLineRange,evidenceLines",
      api,
      {},
      typeOnly,
    ],
    [
      SG,
      "@madarch/plugin-source-git",
      "createGitSource,localSourceFolders,localSourcePolicy",
      `${api},${CS},${co}`,
      {},
    ],
    [SW, "@madarch/plugin-source-worktree", "createWorktreeSource", `${api},${CS},${co}`, {}],
    [CF, "@madarch/contract-fill", CF_S, `${api},${CS}`, {}, typeOnly],
    [EX, "@madarch/plugin-source-excerpt", "createSourceExcerpt", `${api},${co},${CS}`, {}],
    [FS, "@madarch/plugin-file-source", "createFileSource", `${api},${co},${CS}`, {}],
    [FP, "@madarch/fill-plan", FP_S, CF, {}, typeOnly],
    [PF, "@madarch/plugin-fill", "createFill", `${api},${CF},${FP},${co},${CA},${CS},packages/contracts/queue`, {}],
    [FR, "@madarch/plugin-fill-repo", "fillRepo,createFillRepo", `${api},${CF},${CS}`, {}],
    [FM, "@madarch/plugin-fill-markdown", "fillMarkdown,createFillMarkdown", `${api},${CF},${CS}`, {}],
    [FD, "@madarch/plugin-fill-db-schema", "fillDbSchema,createFillDbSchema", `${api},${CF},${CS}`, {}],
    [FA, "@madarch/plugin-fill-agent", "fillAgent,createFillAgent", `${api},${CF}`, {}],
  ] as const;
}
