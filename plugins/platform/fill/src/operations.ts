import { sourceInput } from "@madarch/contract-source";
import type * as F from "@madarch/contract-fill";
import type * as O from "@madarch/contract-operations";
import {
  emptySchema,
  planSchema,
  statusSchema,
  runRootSchema,
  runSchema,
  runConnectedSchema,
  runConfiguredSchema,
} from "./fill.operation-schemas.ts";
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
function runMode(value: unknown): F.FillMode | undefined {
  if (value === undefined || value === "deterministic" || value === "agent") return value;
  return bad("mode");
}
function parseSource(source: unknown, root?: string): F.FillSource {
  if (!isRec(source) || source.id === undefined) return sourceInput(source, root, cStr, cList);
  return {
    kind: "git-repo",
    path: "",
    connectionId: cStr(source.id, "source.id"),
    ...pick(source, ["revision"], cStr),
    ...pick(source, ["include", "exclude"], cList),
  };
}
const parseRun = (i: unknown, sourceRoot?: string) => {
  if (!isRec(i) || (i.budget !== undefined && !isRec(i.budget))) bad("input");
  const r = i as Rec;
  const mode = runMode(r.mode);
  const b = isRec(r.budget)
    ? (pick(r.budget, ["maxTurns", "maxTokens", "timeoutMs"], cPos) as F.FillBudget)
    : undefined;
  return {
    source: parseSource(r.source, sourceRoot),
    ...pick(r, ["producers", "kinds"], cList),
    ...(mode !== undefined ? { mode } : {}),
    ...(b ? { budget: b } : {}),
    ...pick(r, ["requestId", "validFrom", "verifiedAt"], cStr),
  };
};
const dispatch: O.OperationDispatch = {
  sourceSelection: { operation: "connections.list", page: "sources", path: ["source", "id"] },
  fields: [
    { path: ["source", "revision"], label: "source", type: "string" },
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
      source: "Git revision (optional)",
      mode: "Mode",
      deterministic: "Without AI (0 tokens)",
      agent: "With AI",
      kinds: "Entity types",
    },
    ru: {
      source: "Ревизия Git (необязательно)",
      mode: "Режим",
      deterministic: "Без ИИ (0 токенов)",
      agent: "С ИИ",
      kinds: "Типы сущностей",
    },
  },
};
const scopeOf = (c: O.OperationContext) =>
  !c.workspaceId || !c.principal.id || !c.revision
    ? bad("Forbidden")
    : { graphId: c.workspaceId, subject: c.principal.id, revision: c.revision };
type RdFn = (r: unknown, c: O.OperationContext) => unknown;
const rd = (
  name: string,
  description: string,
  locales: O.OperationLocales,
  inputSchema: O.OperationSchema,
  h: RdFn,
  optionalInput?: true,
) =>
  Object.freeze<O.OperationSpec>({
    name,
    description,
    locales,
    permission: "fill.read",
    inputSchema,
    ...(optionalInput ? { optionalInput } : {}),
    handler: (r, c) => Promise.resolve(h(r, c)),
  });
const FILL_LOC = {
  producers: { en: { title: "List fill producers" }, ru: { title: "Список источников заполнения" } },
  plan: { en: { title: "Build fill plan" }, ru: { title: "План заполнения" } },
  run: { en: { title: "Run fill" }, ru: { title: "Запуск заполнения" } },
  status: { en: { title: "Fill status" }, ru: { title: "Статус заполнения" } },
};
function buildRunOp(
  svc: ReturnType<typeof createFillService>,
  sourceRoot?: string,
  connected = false,
): O.OperationSpec {
  return Object.freeze<O.OperationSpec>({
    name: "fill.run",
    description: "Run deterministic or agent fill producers",
    locales: FILL_LOC.run,
    permission: "fill.write",
    mode: "write",
    inputSchema: connected
      ? sourceRoot
        ? runConfiguredSchema
        : runConnectedSchema
      : sourceRoot
        ? runRootSchema
        : runSchema,
    ...(connected ? { dispatch } : {}),
    validate: (input) => {
      parseRun(input, sourceRoot);
      return true;
    },
    inputDescription: "{ source: { revision?, include?, exclude? }, producers?, mode?, kinds?, budget? }",
    inputExample: connected ? { source: { id: "connected-source-id" } } : { source: { path: "/path/to/source" } },
    async handler(r, c) {
      const inp = { ...(parseRun(r, sourceRoot) as Parameters<F.FillService["run"]>[0]), scope: scopeOf(c) };
      const rep = await svc.runWithPrincipal(inp, c.signal, c.runPrincipal, c.scopedInvoke ?? c.invoke);
      return Object.freeze({ outcome: rep.outcome, value: rep });
    },
  });
}
export function buildFillProvider(
  svc: ReturnType<typeof createFillService>,
  sourceRoot?: string,
  connected = false,
): O.OperationProvider {
  const ops = [
    rd(
      "fill.producers",
      "List installed fill producers",
      FILL_LOC.producers,
      emptySchema,
      (_r, c) => ({ items: svc.producers(c.workspaceId) }),
      true,
    ),
    rd(
      "fill.plan",
      "Build ordered fill execution plan",
      FILL_LOC.plan,
      planSchema,
      (r, c) => svc.plan(parsePlan(r).producers, c.workspaceId),
      true,
    ),
    buildRunOp(svc, sourceRoot, connected),
    rd(
      "fill.status",
      "Read fill status for current graph",
      FILL_LOC.status,
      statusSchema,
      (r, c) => svc.status(scopeOf(c).graphId, isRec(r) ? pick(r, ["runId"], cStr).runId : undefined),
      true,
    ),
  ];
  return Object.freeze({ owner: "fill", prefix: "fill", operations: Object.freeze(ops) });
}
