import type * as F from "@madarch/contract-fill";
import type * as O from "@madarch/contract-operations";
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
function parseSrc(raw: unknown): F.FillSource {
  if (!isRec(raw)) bad("source");
  const r = raw as Rec;
  const kind = r.kind ?? "git-repo";
  if (kind !== "git-repo" && kind !== "directory") bad("source.kind");
  return { kind: kind as F.FillSource["kind"], path: cStr(r.path, "path"), ...pick(r, ["revision", "commitSha", "repository"], cStr), ...pick(r, ["include", "exclude"], cList) };
}
const emptyS: O.OperationSchema = { parse: (i) => (i === undefined || (isRec(i) && !Object.keys(i).length) ? {} : bad("input")) };
const planS: O.OperationSchema = { parse: (i) => (i === undefined ? {} : isRec(i) ? pick(i, ["producers"], cList) : bad("input")) };
const runS: O.OperationSchema = {
  parse(i) {
    if (!isRec(i) || (i.budget !== undefined && !isRec(i.budget))) bad("input");
    const r = i as Rec;
    const b = isRec(r.budget) ? (pick(r.budget, ["maxTurns", "maxTokens", "timeoutMs"], cPos) as F.FillBudget) : undefined;
    return { source: parseSrc(r.source), ...pick(r, ["producers"], cList), ...(b ? { budget: b } : {}), ...pick(r, ["requestId", "validFrom", "verifiedAt", "contentLanguage"], cStr) };
  },
};
const scopeOf = (c: O.OperationContext) =>
  !c.workspaceId || !c.principal.id || !c.revision ? bad("Forbidden") : { graphId: c.workspaceId, subject: c.principal.id, revision: c.revision };
export function buildFillProvider(svc: F.FillService): O.OperationProvider {
  const run = async (r: unknown, c: O.OperationContext) => {
    const rep = await svc.run({ ...(r as Parameters<F.FillService["run"]>[0]), scope: scopeOf(c) }, c.signal);
    return Object.freeze({ outcome: rep.outcome, value: rep });
  };
  return Object.freeze({
    owner: "fill",
    prefix: "fill",
    operations: Object.freeze([
      Object.freeze({ name: "fill.producers", description: "List installed fill producers", permission: "fill.read", mode: "read" as const, inputSchema: emptyS, handler: () => Promise.resolve({ items: svc.producers() }) }),
      Object.freeze({ name: "fill.plan", description: "Build ordered fill execution plan", permission: "fill.read", mode: "read" as const, inputSchema: planS, handler: (r: unknown) => Promise.resolve(svc.plan((r as { producers?: readonly string[] }).producers)) }),
      Object.freeze({ name: "fill.run", description: "Run deterministic or agent fill producers", permission: "fill.write", mode: "write" as const, inputSchema: runS, handler: run, inputDescription: "{ source: { kind, path, revision?, repository?, include?, exclude? }, producers?, budget? }", inputExample: { source: { kind: "git-repo", path: "." } } }),
      Object.freeze({ name: "fill.status", description: "Read fill status for current graph", permission: "fill.read", mode: "read" as const, inputSchema: emptyS, handler: (_r: unknown, c: O.OperationContext) => Promise.resolve(svc.status(scopeOf(c).graphId)) }),
    ]),
  });
}
