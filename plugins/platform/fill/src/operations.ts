import { sourceInput } from "@madarch/contract-source";
import type * as F from "@madarch/contract-fill";
import type * as O from "@madarch/contract-operations";
import { emptySchema, planSchema, runRootSchema, runSchema } from "./fill.operation-schemas.ts";
import type { createFillService } from "./orchestrator.ts";
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (k: string): never => {
  throw new Error(`Invalid ${k}`);
};
const cStr = (v: unknown, k: string) => (typeof v === "string" && v.trim() ? v.trim() : bad(k));
const cList = (v: unknown, k: string) =>
  Array.isArray(v) && v.every((i) => typeof i === "string" && i.trim()) ? (v as string[]).map((i) => i.trim()) : bad(k);
const cPos = (v: unknown, k: string) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : bad(k));
const pick = <T>(o: Rec, ks: readonly string[], fn: (v: unknown, k: string) => T) =>
  Object.fromEntries(ks.flatMap((k) => (o[k] === undefined ? [] : [[k, fn(o[k], k)]]))) as Record<string, T>;
const parsePlan = (i: unknown) => (i === undefined ? {} : isRec(i) ? pick(i, ["producers"], cList) : bad("input"));
const parseRun = (i: unknown, sourceRoot?: string) => {
  if (!isRec(i) || (i.budget !== undefined && !isRec(i.budget))) bad("input");
  const r = i as Rec;
  const b = isRec(r.budget) ? (pick(r.budget, ["maxTurns", "maxTokens", "timeoutMs"], cPos) as F.FillBudget) : undefined;
  return {
    source: sourceInput(r.source, sourceRoot, cStr, cList),
    ...pick(r, ["producers"], cList),
    ...(b ? { budget: b } : {}),
    ...pick(r, ["requestId", "validFrom", "verifiedAt"], cStr),
  };
};
const scopeOf = (c: O.OperationContext) =>
  !c.workspaceId || !c.principal.id || !c.revision
    ? bad("Forbidden")
    : { graphId: c.workspaceId, subject: c.principal.id, revision: c.revision };
type RdFn = (r: unknown, c: O.OperationContext) => unknown;
const rd = (name: string, description: string, inputSchema: O.OperationSchema, h: RdFn) =>
  Object.freeze<O.OperationSpec>({
    name,
    description,
    permission: "fill.read",
    inputSchema,
    handler: (r, c) => Promise.resolve(h(r, c)),
  });
export function buildFillProvider(svc: ReturnType<typeof createFillService>, sourceRoot?: string): O.OperationProvider {
  const runOp = Object.freeze<O.OperationSpec>({
    name: "fill.run",
    description: "Run deterministic or agent fill producers",
    permission: "fill.write",
    mode: "write",
    inputSchema: sourceRoot ? runRootSchema : runSchema,
    validate: (input) => {
      parseRun(input, sourceRoot);
      return true;
    },
    inputDescription: "{ source: { revision?, include?, exclude? }, producers?, budget? }",
    inputExample: { source: { revision: "HEAD" } },
    async handler(r, c) {
      const inp = { ...(parseRun(r, sourceRoot) as Parameters<F.FillService["run"]>[0]), scope: scopeOf(c) };
      const rep = await svc.runWithPrincipal(inp, c.signal, c.runPrincipal, c.scopedInvoke);
      return Object.freeze({ outcome: rep.outcome, value: rep });
    },
  });
  const ops = [
    rd("fill.producers", "List installed fill producers", emptySchema, () => ({ items: svc.producers() })),
    rd("fill.plan", "Build ordered fill execution plan", planSchema, (r) => svc.plan(parsePlan(r).producers)),
    runOp,
    rd("fill.status", "Read fill status for current graph", emptySchema, (_r, c) => svc.status(scopeOf(c).graphId)),
  ];
  return Object.freeze({ owner: "fill", prefix: "fill", operations: Object.freeze(ops) });
}
