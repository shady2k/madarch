import type { FillBudget, FillService, FillSource } from "@madarch/contract-fill";
import type { OperationContext, OperationProvider, OperationSchema, OperationSpec } from "@madarch/contract-operations";

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function optStr(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !v.trim()) throw new Error(`Invalid ${key}`);
  return v.trim();
}

function optStrList(obj: Record<string, unknown>, key: string): readonly string[] | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((item) => typeof item === "string" && item.trim().length > 0)) {
    throw new Error(`Invalid ${key}`);
  }
  return v.map((item: string) => item.trim());
}

function optPosInt(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new Error(`Invalid ${key}`);
  return v;
}

function parseSourceFilters(raw: Record<string, unknown>) {
  const [include, exclude] = [optStrList(raw, "include"), optStrList(raw, "exclude")];
  return {
    ...(include !== undefined ? { include } : {}),
    ...(exclude !== undefined ? { exclude } : {}),
  };
}

function parseSourceMeta(raw: Record<string, unknown>) {
  const [revision, commitSha, repository] = [
    optStr(raw, "revision"),
    optStr(raw, "commitSha"),
    optStr(raw, "repository"),
  ];
  return {
    ...(revision !== undefined ? { revision } : {}),
    ...(commitSha !== undefined ? { commitSha } : {}),
    ...(repository !== undefined ? { repository } : {}),
  };
}

function parseSource(raw: unknown): FillSource {
  if (!isRec(raw)) throw new Error("Invalid source");
  const kind = raw.kind === undefined ? "git-repo" : raw.kind;
  if (kind !== "git-repo" && kind !== "directory") throw new Error("Invalid source.kind");
  const srcPath = optStr(raw, "path");
  if (!srcPath) throw new Error("Missing source.path");
  return { kind, path: srcPath, ...parseSourceMeta(raw), ...parseSourceFilters(raw) };
}

function parseBudget(raw: unknown): FillBudget | undefined {
  if (raw === undefined) return undefined;
  if (!isRec(raw)) throw new Error("Invalid budget");
  const [maxTurns, maxTokens, timeoutMs] = [
    optPosInt(raw, "maxTurns"),
    optPosInt(raw, "maxTokens"),
    optPosInt(raw, "timeoutMs"),
  ];
  return {
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

const emptySchema: OperationSchema = {
  parse(input) {
    if (input === undefined) return {};
    if (!isRec(input) || Object.keys(input).length > 0) throw new Error("Expected empty object");
    return {};
  },
};

const planSchema: OperationSchema = {
  parse(input) {
    if (input === undefined) return {};
    if (!isRec(input)) throw new Error("Expected object");
    const producers = optStrList(input, "producers");
    return producers !== undefined ? { producers } : {};
  },
};

interface RunArgs {
  readonly source: FillSource;
  readonly producers?: readonly string[];
  readonly budget?: FillBudget;
  readonly requestId?: string;
  readonly validFrom?: string;
  readonly verifiedAt?: string;
}

const runSchema: OperationSchema = {
  parse(input): RunArgs {
    if (!isRec(input)) throw new Error("Expected object");
    const producers = optStrList(input, "producers");
    const budget = parseBudget(input.budget);
    const [requestId, validFrom, verifiedAt] = [
      optStr(input, "requestId"),
      optStr(input, "validFrom"),
      optStr(input, "verifiedAt"),
    ];
    return {
      source: parseSource(input.source),
      ...(producers !== undefined ? { producers } : {}),
      ...(budget !== undefined ? { budget } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(validFrom !== undefined ? { validFrom } : {}),
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
    };
  },
};

function requireScope(ctx: OperationContext) {
  if (!ctx.workspaceId || !ctx.principal.id || !ctx.revision) throw new Error("Forbidden");
  return { graphId: ctx.workspaceId, subject: ctx.principal.id, revision: ctx.revision };
}

function buildReadOps(service: FillService): OperationSpec[] {
  const producersOp: OperationSpec = {
    name: "fill.producers",
    description: "List installed fill producers",
    permission: "fill.read",
    mode: "read",
    inputSchema: emptySchema,
    handler: () => Promise.resolve({ items: service.producers() }),
  };
  const planOp: OperationSpec = {
    name: "fill.plan",
    description: "Plan fill execution order (deterministic before gaps)",
    permission: "fill.read",
    mode: "read",
    inputSchema: planSchema,
    handler: (raw) => Promise.resolve(service.plan((raw as { readonly producers?: readonly string[] }).producers)),
  };
  const statusOp: OperationSpec = {
    name: "fill.status",
    description: "Read fill execution status for the active graph",
    permission: "fill.read",
    mode: "read",
    inputSchema: emptySchema,
    handler: (_raw, ctx) => Promise.resolve(service.status(requireScope(ctx).graphId)),
  };
  return [Object.freeze(producersOp), Object.freeze(planOp), Object.freeze(statusOp)];
}

function buildRunOp(service: FillService): OperationSpec {
  const runOp: OperationSpec = {
    name: "fill.run",
    description: "Run selected fill producers and idempotently write facts into the graph",
    permission: "fill.write",
    mode: "write",
    inputSchema: runSchema,
    inputDescription: "{ source: { kind, path, revision?, repository?, include?, exclude? }, producers?, budget? }",
    inputExample: { source: { kind: "git-repo", path: "." } },
    handler: async (raw, ctx) => {
      const report = await service.run({ ...(raw as RunArgs), scope: requireScope(ctx) }, ctx.signal);
      return { outcome: report.outcome, value: report };
    },
  };
  return Object.freeze(runOp);
}

export function buildFillProvider(service: FillService): OperationProvider {
  return Object.freeze({
    owner: "fill",
    prefix: "fill",
    operations: Object.freeze([...buildReadOps(service), buildRunOp(service)]),
  });
}
