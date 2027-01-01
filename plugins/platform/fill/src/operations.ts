import { sourceInput } from "@madarch/contract-source";
import * as F from "@madarch/contract-fill";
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
type RawInput = Parameters<O.OperationSpec["handler"]>[0];
const isRec = (v: RawInput): v is object => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (k: string): never => {
  throw new Error(`Invalid ${k}`);
};
const cStr = (v: RawInput, k: string) => (typeof v === "string" && v.trim() ? v.trim() : bad(k));
const cList = (v: RawInput, k: string) => (Array.isArray(v) ? v.map((item) => cStr(item, k)) : bad(k));
const cPos = (v: RawInput, k: string) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : bad(k));
function pick<K extends string, T>(o: object, keys: readonly K[], parse: (v: RawInput, k: K) => T) {
  const picked: Partial<Record<K, T>> = {};
  for (const key of keys) {
    const value: RawInput = Reflect.get(o, key);
    if (value !== undefined) picked[key] = parse(value, key);
  }
  return picked;
}
function assignment(entry: RawInput): readonly [string, string] {
  if (!isRec(entry)) return bad("assignments");
  return [
    cStr("kind" in entry ? entry.kind : undefined, "assignments"),
    cStr("producerId" in entry ? entry.producerId : undefined, "assignments"),
  ];
}
function parseAssignments(raw: object): { assignments?: Readonly<Record<string, string>> } {
  const assignments = "assignments" in raw ? raw.assignments : undefined;
  if (assignments === undefined) return {};
  if (!Array.isArray(assignments)) return bad("assignments");
  const out: Record<string, string> = {};
  for (const entry of assignments) {
    const [kind, producerId] = assignment(entry);
    if (out[kind] !== undefined) return bad("assignments");
    out[kind] = producerId;
  }
  return { assignments: out };
}
const parsePlan = (
  r: object | undefined,
  sourceRoot?: string,
): {
  producers?: readonly string[];
  kinds?: readonly string[];
  assignments?: Readonly<Record<string, string>>;
  source?: F.FillSource;
} => {
  if (r === undefined) return {};
  return {
    ...pick(r, ["producers", "kinds"], cList),
    ...parseAssignments(r),
    ...("source" in r && r.source !== undefined ? { source: parseSource(r.source, sourceRoot) } : {}),
  };
};
function parseSource(source: RawInput, root?: string): F.FillSource {
  if (!isRec(source) || !("id" in source) || source.id === undefined) return sourceInput(source, root);
  return {
    kind: "git-repo",
    path: "",
    connectionId: cStr(source.id, "source.id"),
    ...pick(source, ["revision"], cStr),
    ...pick(source, ["include", "exclude"], cList),
  };
}
const parseRun = (r: object, sourceRoot?: string): Omit<F.FillRunInput, "scope"> => {
  const budget = "budget" in r ? r.budget : undefined;
  if (budget !== undefined && !isRec(budget)) return bad("input");
  const b: F.FillBudget | undefined =
    budget === undefined ? undefined : pick(budget, ["maxTurns", "maxTokens", "timeoutMs"], cPos);
  return {
    source: parseSource("source" in r ? r.source : undefined, sourceRoot),
    ...pick(r, ["producers", "kinds"], cList),
    ...parseAssignments(r),
    ...(b ? { budget: b } : {}),
    ...pick(r, ["requestId", "validFrom", "verifiedAt"], cStr),
  };
};
const aiOnly = { path: ["producers"] as const, contains: "agent" };
const dispatch: O.OperationDispatch = {
  sourceSelection: { operation: "connections.list", page: "sources", path: ["source", "id"] },
  availability: {
    operation: "fill.plan",
    when: aiOnly,
    forward: [["producers"], ["kinds"], ["assignments"]],
    problemPath: ["blockedByAi"],
    hint: "ai-unavailable-hint",
    readyPath: ["aiAvailable"],
    details: {
      operation: "ai.settings.policy.get",
      label: "ai-available",
      fields: [
        { label: "ai-profile", path: ["profileId"] },
        { label: "ai-model", path: ["model"] },
      ],
    },
    readyActionLabel: "ai-configure",
    loadingHint: "ai-checking",
    errorHint: "ai-check-error",
    action: { label: "ai-unavailable-action", href: "#settings?section=ai-agent" },
  },
  fields: [
    { path: ["source", "revision"], label: "source", type: "string" },
    {
      path: ["producers"],
      label: "producers",
      type: "choice-list",
      defaultValue: [],
      options: [
        { value: "", label: "producers-deterministic" },
        { value: "agent", label: "producers-ai" },
      ],
    },
    { path: ["kinds"], label: "kinds", type: "entity-kinds" },
    { path: ["budget", "maxTurns"], label: "budget-max-turns", type: "number", min: 1, when: aiOnly },
    { path: ["budget", "maxTokens"], label: "budget-max-tokens", type: "number", min: 1, when: aiOnly },
    { path: ["budget", "timeoutMs"], label: "budget-timeout-ms", type: "number", min: 1, when: aiOnly },
  ],
  locales: {
    en: {
      source: "Git revision (optional)",
      "source-placeholder": "Branch, tag, or commit hash",
      kinds: "Entity types",
      producers: "Fill mode",
      "producers-deterministic": "Deterministic (0 tokens)",
      "producers-ai": "With AI (agent)",
      "producers-hint":
        "Deterministic extractors spend no tokens and skip uncovered types; AI runs the configured agent producer for gaps.",
      "budget-max-turns": "AI turn limit",
      "budget-max-turns-hint": "Optional positive whole number; leave empty to use the server AI budget defaults.",
      "budget-max-tokens": "Token budget",
      "budget-max-tokens-hint": "Optional positive token limit; leave empty to use the server AI budget defaults.",
      "budget-timeout-ms": "AI timeout (ms)",
      "budget-timeout-ms-hint":
        "Optional positive timeout in milliseconds; leave empty to use the server AI budget defaults.",
      "ai-unavailable-hint": "Configure and enable an AI agent to run this mode.",
      "ai-unavailable-action": "Go to Settings → AI agent",
      "ai-available": "AI agent is ready",
      "ai-profile": "Profile",
      "ai-model": "Model",
      "ai-configure": "Configure",
      "ai-checking": "Checking AI agent settings…",
      "ai-check-error": "Could not check the AI agent settings.",
    },
    ru: {
      source: "Ревизия Git (необязательно)",
      "source-placeholder": "Ветка, тег или хеш коммита",
      kinds: "Типы сущностей",
      producers: "Режим заполнения",
      "producers-deterministic": "Детерминированно (0 токенов)",
      "producers-ai": "С ИИ (агент)",
      "producers-hint":
        "Детерминированные экстракторы не тратят токены и пропускают непокрытые типы; ИИ запускает настроенного агента для пробелов.",
      "budget-max-turns": "Лимит шагов ИИ",
      "budget-max-turns-hint":
        "Необязательное целое положительное число; оставьте пустым, чтобы использовать бюджет ИИ по умолчанию.",
      "budget-max-tokens": "Лимит токенов",
      "budget-max-tokens-hint":
        "Необязательный положительный лимит токенов; оставьте пустым, чтобы использовать бюджет ИИ по умолчанию.",
      "budget-timeout-ms": "Таймаут ИИ (мс)",
      "budget-timeout-ms-hint":
        "Необязательный положительный таймаут в миллисекундах; оставьте пустым, чтобы использовать бюджет ИИ по умолчанию.",
      "ai-unavailable-hint": "Настройте и включите ИИ-агента, чтобы запустить заполнение в этом режиме.",
      "ai-unavailable-action": "Перейти в Настройки → ИИ-агент",
      "ai-available": "ИИ-агент готов к запуску",
      "ai-profile": "Профиль",
      "ai-model": "Модель",
      "ai-configure": "Настроить",
      "ai-checking": "Проверяем настройки ИИ-агента…",
      "ai-check-error": "Не удалось проверить настройки ИИ-агента.",
    },
  },
};
const scopeOf = (c: O.OperationContext) =>
  !c.workspaceId || !c.principal.id || !c.revision
    ? bad("Forbidden")
    : { graphId: c.workspaceId, subject: c.principal.id, revision: c.revision };
const rd = <Out extends object>(
  name: string,
  description: string,
  locales: O.OperationLocales,
  inputSchema: O.OperationSchema,
  h: (...args: Parameters<O.OperationSpec["handler"]>) => Out | Promise<Out>,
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
    description: "Run fill DAG plan across configured producers",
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
      if (!isRec(input)) return bad("input");
      parseRun(input, sourceRoot);
      return true;
    },
    inputDescription: "{ source: { revision?, include?, exclude? }, producers?, kinds?, budget? }",
    inputExample: connected ? { source: { id: "connected-source-id" } } : { source: { path: "/path/to/source" } },
    async handler(r, c) {
      if (!isRec(r)) return bad("input");
      const inp = { ...parseRun(r, sourceRoot), scope: scopeOf(c) };
      const rep = await svc.runWithPrincipal(inp, c.signal, c.runPrincipal, c.scopedInvoke ?? c.invoke);
      c.journalRun?.({ id: rep.runId, status: rep.status });
      return Object.freeze({ outcome: rep.outcome, value: rep });
    },
  });
}
function buildPlanOp(svc: ReturnType<typeof createFillService>, sourceRoot?: string): O.OperationSpec {
  return rd(
    "fill.plan",
    "Build DAG fill execution plan",
    FILL_LOC.plan,
    planSchema,
    (r, c) => {
      if (r !== undefined && !isRec(r)) return bad("input");
      const p = parsePlan(r, sourceRoot);
      return svc.planAsync(
        p.producers,
        c.workspaceId,
        p.kinds,
        p.source,
        c.signal,
        c.scopedInvoke ?? c.invoke,
        p.assignments,
      );
    },
    true,
  );
}
export function buildFillProvider(
  svc: ReturnType<typeof createFillService>,
  sourceRoot?: string,
  connected = false,
): O.OperationProvider {
  const ops = [
    rd(
      F.fillProducersOperation.name,
      "List installed fill producers",
      FILL_LOC.producers,
      emptySchema,
      (_r, c) => ({ items: svc.producers(c.workspaceId) }),
      true,
    ),
    buildPlanOp(svc, sourceRoot),
    buildRunOp(svc, sourceRoot, connected),
    rd(
      F.fillStatusOperation.name,
      "Read fill status for current graph",
      FILL_LOC.status,
      statusSchema,
      (r, c) => svc.status(scopeOf(c).graphId, isRec(r) ? pick(r, ["runId"], cStr).runId : undefined),
      true,
    ),
  ];
  return Object.freeze({ owner: "fill", prefix: "fill", operations: Object.freeze(ops) });
}
