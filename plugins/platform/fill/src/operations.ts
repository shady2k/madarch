import { sourceInput } from "@madarch/contract-source";
import type * as F from "@madarch/contract-fill";
import type * as O from "@madarch/contract-operations";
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
const emptyS: O.OperationSchema = {
  parse: (i) => (i === undefined || (isRec(i) && !Object.keys(i).length) ? {} : bad("input")),
};
const planS: O.OperationSchema = {
  parse: (i) => (i === undefined ? {} : isRec(i) ? pick(i, ["producers"], cList) : bad("input")),
};
const dispatch: O.OperationDispatch = {
  fields: [
    { path: ["source", "revision"], label: "source", type: "string", required: true },
    {
      path: ["mode"],
      label: "mode",
      type: "choice",
      options: [
        { value: "deterministic", label: "deterministic" },
        { value: "agent", label: "agent" },
      ],
    },
    { path: ["kinds"], label: "kinds", type: "entity-kinds" },
  ],
  locales: {
    en: {
      source: "Source (Git revision)",
      mode: "Mode",
      deterministic: "Without AI (0 tokens)",
      agent: "With AI",
      kinds: "Entity types",
    },
    ru: {
      source: "Источник (ревизия Git)",
      mode: "Режим",
      deterministic: "Без ИИ (0 токенов)",
      agent: "С ИИ",
      kinds: "Типы сущностей",
    },
  },
};
function runMode(value: unknown): F.FillMode | undefined {
  if (value === undefined || value === "deterministic" || value === "agent") return value;
  return bad("mode");
}
const runS = (sourceRoot?: string): O.OperationSchema => ({
  ...(sourceRoot ? { dispatch } : {}),
  parse(i) {
    if (!isRec(i) || (i.budget !== undefined && !isRec(i.budget))) bad("input");
    const r = i as Rec;
    const mode = runMode(r.mode);
    const b = isRec(r.budget)
      ? (pick(r.budget, ["maxTurns", "maxTokens", "timeoutMs"], cPos) as F.FillBudget)
      : undefined;
    return {
      source: sourceInput(r.source, sourceRoot, cStr, cList),
      ...pick(r, ["producers", "kinds"], cList),
      ...(mode !== undefined ? { mode } : {}),
      ...(b ? { budget: b } : {}),
      ...pick(r, ["requestId", "validFrom", "verifiedAt"], cStr),
    };
  },
});
const scopeOf = (c: O.OperationContext) =>
  !c.workspaceId || !c.principal.id || !c.revision
    ? bad("Forbidden")
    : { graphId: c.workspaceId, subject: c.principal.id, revision: c.revision };
type RdFn = (r: unknown, c: O.OperationContext) => unknown;
const rd = (name: string, description: string, locales: O.OperationLocales, inputSchema: O.OperationSchema, h: RdFn) =>
  Object.freeze<O.OperationSpec>({
    name,
    description,
    locales,
    permission: "fill.read",
    inputSchema,
    handler: (r, c) => Promise.resolve(h(r, c)),
  });
const FILL_LOC = {
  producers: { en: { title: "List fill producers" }, ru: { title: "Список источников заполнения" } },
  plan: { en: { title: "Build fill plan" }, ru: { title: "План заполнения" } },
  run: { en: { title: "Run fill" }, ru: { title: "Запуск заполнения" } },
  status: { en: { title: "Fill status" }, ru: { title: "Статус заполнения" } },
};
export function buildFillProvider(svc: ReturnType<typeof createFillService>, sourceRoot?: string): O.OperationProvider {
  const runOp = Object.freeze<O.OperationSpec>({
    name: "fill.run",
    description: "Run deterministic or agent fill producers",
    locales: FILL_LOC.run,
    permission: "fill.write",
    mode: "write",
    inputSchema: runS(sourceRoot),
    inputDescription: "{ source: { revision?, include?, exclude? }, producers?, mode?, kinds?, budget? }",
    inputExample: { source: { revision: "HEAD" } },
    async handler(r, c) {
      const inp = { ...(r as Parameters<F.FillService["run"]>[0]), scope: scopeOf(c) };
      const rep = await svc.runWithPrincipal(inp, c.signal, c.runPrincipal, c.scopedInvoke);
      return Object.freeze({ outcome: rep.outcome, value: rep });
    },
  });
  const ops = [
    rd("fill.producers", "List installed fill producers", FILL_LOC.producers, emptyS, (_r, c) => ({
      items: svc.producers(c.workspaceId),
    })),
    rd("fill.plan", "Build ordered fill execution plan", FILL_LOC.plan, planS, (r, c) =>
      svc.plan((r as Rec).producers as string[], c.workspaceId),
    ),
    runOp,
    rd("fill.status", "Read fill status for current graph", FILL_LOC.status, emptyS, (_r, c) =>
      svc.status(scopeOf(c).graphId),
    ),
  ];
  return Object.freeze({ owner: "fill", prefix: "fill", operations: Object.freeze(ops) });
}
