import { requiresAiProducer } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
export type ExecResult = { report: F.FillProducerReport; commitSha: string; outcome: F.FillOutcome };
export type AnyProducer = F.FillProducer;
export type DagPlanOptions = {
  readonly producerIds?: readonly string[];
  readonly kinds?: readonly string[];
  readonly requiredOwners?: Readonly<Record<string, string | readonly string[]>>;
  readonly requiredParentGroups?: Readonly<Record<string, readonly (readonly string[])[]>>;
  readonly assignments?: Readonly<Record<string, string>>;
  readonly unit?: string;
  readonly aiAvailable?: boolean;
};
export const zeroCounters = (): F.FillCounters =>
  Object.freeze({ created: 0, updated: 0, deleted: 0, fresh: 0, skipped: 0, errors: 0, needsReview: 0 });
export const sumCounters = (a: F.FillCounters, b: F.FillCounters): F.FillCounters =>
  Object.freeze({
    created: a.created + b.created,
    updated: a.updated + b.updated,
    deleted: a.deleted + b.deleted,
    fresh: a.fresh + b.fresh,
    skipped: a.skipped + b.skipped,
    errors: a.errors + b.errors,
    needsReview: a.needsReview + b.needsReview,
  });
export function describeProducer(p: AnyProducer, active: ReadonlySet<string>): F.FillProducerDescriptor {
  const dec = p.produces === "*" ? [...active].sort() : [...p.produces];
  return Object.freeze({
    id: p.id,
    name: p.name,
    locales: p.locales,
    coverage: p.coverage,
    produces: p.produces === "*" ? "*" : Object.freeze([...p.produces]),
    ...(p.reads ? { reads: Object.freeze([...p.reads]) } : {}),
    ...(p.dependsOn ? { dependsOn: Object.freeze([...p.dependsOn]) } : {}),
    ...(p.capabilities ? { capabilities: Object.freeze([...p.capabilities]) } : {}),
    ...(requiresAiProducer(p) ? { requiresAi: true } : {}),
    availableKinds: Object.freeze(dec.filter((k) => active.has(k))),
    disabledKinds: Object.freeze(p.produces === "*" ? [] : dec.filter((k) => !active.has(k))),
  });
}
export function selectProducers(ps: readonly AnyProducer[], req?: readonly string[]) {
  const byId = [...ps].sort((a, b) => a.id.localeCompare(b.id));
  if (!req) return { selected: byId.filter((p) => p.coverage === "full"), skipped: [] as string[] };
  const [w, a] = [new Set(req), new Set(byId.map((p) => p.id))];
  return { selected: byId.filter((p) => w.has(p.id)), skipped: [...w].filter((id) => !a.has(id)).sort() };
}
const parentKinds = (value: string | readonly string[] | undefined): readonly string[] =>
  typeof value === "string" ? [value] : (value ?? []);
function expandKinds(
  base: readonly string[],
  parentsOf: (kind: string) => readonly string[],
): { readonly requested: Set<string>; readonly added: Set<string> } {
  const requested = new Set(base);
  const added = new Set<string>();
  const queue = [...requested];
  while (queue.length) {
    const kind = queue.shift()!;
    for (const owner of parentsOf(kind)) {
      if (requested.has(owner) || added.has(owner)) continue;
      added.add(owner);
      queue.push(owner);
    }
  }
  return { requested, added };
}
function detectCycles(nodes: readonly F.FillPlanNode[]): F.FillPlanDiagnostic[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const seen = new Set<string>();
  const out: F.FillPlanDiagnostic[] = [];
  const dfs = (id: string) => {
    state.set(id, 1);
    stack.push(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      const s = state.get(dep);
      if (s === 1) {
        const chain = [...stack.slice(stack.indexOf(dep)), dep];
        const key = [...chain].sort().join("|");
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ code: "cycle", message: `Cyclic dependency: ${chain.join(" -> ")}`, chain, nodeId: id });
        }
      } else if (!s && byId.has(dep)) dfs(dep);
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const n of nodes) if (!state.get(n.id)) dfs(n.id);
  return out;
}
export function checkAiRequirement(nodes: readonly F.FillPlanNode[], aiAvailable: boolean): F.FillAiBlock | undefined {
  if (aiAvailable) return undefined;
  const aiNodes = nodes.filter((n) => n.requiresAi && n.status !== "skipped");
  if (!aiNodes.length) return undefined;
  const ids = aiNodes.map((n) => n.id);
  const msg =
    `AI is not configured in madarch, but plan step(s) require AI: ${ids.join(", ")}. ` +
    `Connect an AI provider in madarch settings or fill the workspace using an external agent via CLI/MCP.`;
  return Object.freeze({
    message: msg,
    nodeIds: Object.freeze(ids),
    actions: Object.freeze(["configure_ai", "external_agent_cli_mcp"]),
  });
}
function withDependencies(
  n: F.FillPlanNode,
  deps: ReadonlySet<string>,
  alternatives: readonly F.FillPlanNode["dependsOn"][],
): F.FillPlanNode {
  const dependsOn = Object.freeze([...deps].sort());
  return Object.freeze({
    ...n,
    dependsOn,
    ...(alternatives.length ? { dependsOnAny: Object.freeze(alternatives) } : {}),
    status: dependsOn.length || alternatives.length ? ("waiting" as const) : ("pending" as const),
  });
}
function planParentGroups(
  n: F.FillPlanNode,
  groups: readonly (readonly string[])[],
  byKind: ReadonlyMap<string, readonly string[]>,
  deps: Set<string>,
  diagnostics: F.FillPlanDiagnostic[],
): { alternatives?: readonly F.FillPlanNode["dependsOn"][]; message?: string } {
  const alternatives: F.FillPlanNode["dependsOn"][] = [];
  for (const group of groups) {
    // The executor resolves same-kind refs within a batch or against existing data.
    if (group.includes(n.kind)) continue;
    const candidates = [...new Set(group.flatMap((kind) => byKind.get(kind) ?? []))].sort();
    const [candidate] = candidates;
    if (candidates.length === 1 && candidate) deps.add(candidate);
    else if (candidates.length) alternatives.push(Object.freeze(candidates));
    else {
      const message = `No producer for required parent of ${n.kind} (expected ${group.join(" or ")})`;
      diagnostics.push({ code: "missing_parent", message, nodeId: n.id, kind: n.kind, producerIds: [n.pluginId] });
      return { message };
    }
  }
  return { alternatives };
}
export function buildDagPlan(
  ps: readonly AnyProducer[],
  active: ReadonlySet<string>,
  opts: DagPlanOptions = {},
): F.FillPlan {
  const byId = [...ps].sort((a, b) => a.id.localeCompare(b.id));
  const { selected, skipped } = selectProducers(ps, opts.producerIds);
  const unit = opts.unit?.trim() || "default";
  const owners = opts.requiredOwners ?? {};
  const groups = opts.requiredParentGroups ?? {};
  const assignments = opts.assignments ?? {};
  const diagnostics: F.FillPlanDiagnostic[] = skipped.map((id) => ({
    code: "unknown_producer",
    message: `Producer not installed: ${id}`,
    producerIds: [id],
  }));
  const full = selected.filter((p) => p.coverage === "full");
  const selectedGaps = selected.filter((p) => p.coverage === "gaps");
  const gaps =
    opts.producerIds && !opts.kinds
      ? selectedGaps
      : selectedGaps.length > 0
        ? selectedGaps
        : byId.filter((p) => p.coverage === "gaps");
  const baseKinds = opts.kinds
    ? [...opts.kinds]
    : [
        ...new Set(full.flatMap((p) => (p.produces === "*" ? [...active] : p.produces.filter((k) => active.has(k))))),
      ].sort();
  const { requested, added } = expandKinds(baseKinds, (kind) => [
    ...parentKinds(owners[kind]),
    ...(groups[kind] ?? []).flat(),
  ]);
  const targetKinds = [...new Set([...requested, ...added])].sort();
  const excludedByAssignment = new Set<string>();
  const providersByKind = new Map<string, AnyProducer[]>();
  for (const kind of targetKinds) {
    const matched = full.filter((p) => p.produces === "*" || p.produces.includes(kind));
    const assignedId = assignments[kind];
    if (matched.length > 0 && assignedId !== undefined) {
      const assigned = matched.find((p) => p.id === assignedId);
      if (assigned) {
        for (const candidate of matched) if (candidate.id !== assigned.id) excludedByAssignment.add(candidate.id);
        providersByKind.set(kind, [assigned]);
        continue;
      }
      diagnostics.push({
        code: "coverage_conflict",
        message: `Assigned producer "${assignedId}" does not cover kind "${kind}": ${matched.map((p) => p.id).join(", ")}`,
        kind,
        producerIds: matched.map((p) => p.id),
      });
      providersByKind.set(kind, matched);
      continue;
    }
    if (matched.length > 1)
      diagnostics.push({
        code: "coverage_conflict",
        message: `Multiple producers claim kind "${kind}": ${matched.map((p) => p.id).join(", ")}`,
        kind,
        producerIds: matched.map((p) => p.id),
      });
    providersByKind.set(kind, matched);
  }
  const usedGapIds = new Set<string>();
  const rawNodes: F.FillPlanNode[] = [];
  for (const kind of targetKinds) {
    const reason: F.FillPlanNodeReason = added.has(kind) ? "dependency" : "selected";
    const matched = providersByKind.get(kind) ?? [];
    if (matched.length > 0) {
      for (const p of matched) {
        const ai = requiresAiProducer(p);
        rawNodes.push({
          id: `${p.id}:${kind}:${unit}`,
          title: `${p.name} · ${kind}`,
          kind,
          unit,
          pluginId: p.id,
          pluginName: p.name,
          dependsOn: [],
          reason,
          status: "pending",
          ...(ai ? { requiresAi: true } : {}),
          counters: zeroCounters(),
        });
      }
    } else if (gaps.length > 0) {
      const assignedId = assignments[kind];
      const p =
        assignedId !== undefined
          ? gaps.find((candidate) => candidate.id === assignedId)
          : gaps.length === 1
            ? gaps[0]
            : undefined;
      if (p) {
        if (assignedId !== undefined) {
          for (const candidate of gaps) if (candidate.id !== p.id) excludedByAssignment.add(candidate.id);
        }
        usedGapIds.add(p.id);
        rawNodes.push({
          id: `${p.id}:${kind}:${unit}`,
          title: `${p.name} · ${kind}`,
          kind,
          unit,
          pluginId: p.id,
          pluginName: p.name,
          dependsOn: [],
          reason: "gap",
          status: "pending",
          requiresAi: true,
          counters: zeroCounters(),
        });
      } else {
        diagnostics.push({
          code: "coverage_conflict",
          message:
            assignedId !== undefined
              ? `Assigned gap producer "${assignedId}" is not available for kind "${kind}": ${gaps.map((g) => g.id).join(", ")}`
              : `Multiple gap producers claim kind "${kind}": ${gaps.map((g) => g.id).join(", ")}`,
          kind,
          producerIds: gaps.map((g) => g.id),
        });
        rawNodes.push({
          id: `unassigned:${kind}:${unit}`,
          title: kind,
          kind,
          unit,
          pluginId: "unassigned",
          pluginName: "Unassigned",
          dependsOn: [],
          reason,
          status: "skipped",
          skipReason: "coverage_conflict",
          counters: zeroCounters(),
        });
      }
    } else if (opts.kinds || added.has(kind)) {
      diagnostics.push({ code: "unsupported_kind", message: `No producer covers kind "${kind}"`, kind });
      rawNodes.push({
        id: `unassigned:${kind}:${unit}`,
        title: kind,
        kind,
        unit,
        pluginId: "unassigned",
        pluginName: "Unassigned",
        dependsOn: [],
        reason,
        status: "skipped",
        skipReason: "unsupported",
        counters: zeroCounters(),
      });
    }
  }
  // Ensure explicitly selected producers are never silently dropped, without executing coverage mismatches or assignment-excluded producers as "*".
  if (opts.producerIds) {
    for (const p of selected) {
      if (!rawNodes.some((n) => n.pluginId === p.id)) {
        if (excludedByAssignment.has(p.id)) continue;
        if (opts.kinds && p.coverage === "gaps") continue;
        const mismatch = Boolean(opts.kinds) && p.produces !== "*" && !targetKinds.some((k) => p.produces.includes(k));
        if (mismatch) {
          diagnostics.push({
            code: "unsupported_kind",
            message: `Producer "${p.id}" does not cover requested kind(s): ${opts.kinds!.join(", ")}`,
            producerIds: [p.id],
          });
          rawNodes.push({
            id: `${p.id}:mismatch:${unit}`,
            title: p.name,
            kind: "*",
            unit,
            pluginId: p.id,
            pluginName: p.name,
            dependsOn: [],
            reason: p.coverage === "gaps" ? "gap" : "selected",
            status: "skipped",
            skipReason: "coverage_mismatch",
            counters: zeroCounters(),
          });
          continue;
        }
        const ai = requiresAiProducer(p);
        rawNodes.push({
          id: `${p.id}:*:${unit}`,
          title: p.name,
          kind: "*",
          unit,
          pluginId: p.id,
          pluginName: p.name,
          dependsOn: [],
          reason: p.coverage === "gaps" ? "gap" : "selected",
          status: "pending",
          ...(ai ? { requiresAi: true } : {}),
          counters: zeroCounters(),
        });
      }
    }
  }
  const byKind = new Map<string, string[]>();
  const byKindAll = new Map<string, string[]>();
  const byPlugin = new Map<string, string[]>();
  for (const n of rawNodes) {
    byKindAll.set(n.kind, [...(byKindAll.get(n.kind) ?? []), n.id]);
    if (n.status === "skipped") continue;
    byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n.id]);
    byPlugin.set(n.pluginId, [...(byPlugin.get(n.pluginId) ?? []), n.id]);
  }
  const selectedIds = new Set(selected.map((p) => p.id));
  const activeProducerIds = new Set(rawNodes.filter((n) => n.status !== "skipped").map((n) => n.pluginId));
  const includedProducers = [...selected, ...gaps.filter((p) => usedGapIds.has(p.id) && !selectedIds.has(p.id))]
    .filter(
      (p) => activeProducerIds.has(p.id) || (!excludedByAssignment.has(p.id) && !(opts.kinds && p.coverage === "gaps")),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const descriptors = Object.freeze(includedProducers.map((p) => describeProducer(p, active)));
  const prodById = new Map(includedProducers.map((p) => [p.id, p]));
  const nodes = rawNodes.map((n): F.FillPlanNode => {
    if (n.status === "skipped") return Object.freeze(n);
    const deps = new Set<string>();
    for (const owner of parentKinds(owners[n.kind])) {
      if (owner === n.kind) continue;
      const activeOwners = byKind.get(owner) ?? [];
      const ownerTargets = activeOwners.length > 0 ? activeOwners : (byKindAll.get(owner) ?? []);
      for (const id of ownerTargets) if (id !== n.id) deps.add(id);
    }
    const prod = prodById.get(n.pluginId);
    if (prod?.reads) {
      for (const rk of prod.reads)
        for (const id of byKind.get(rk) ?? []) if (id !== n.id && !id.startsWith(`${n.pluginId}:`)) deps.add(id);
    }
    if (prod?.dependsOn) {
      for (const dep of prod.dependsOn) {
        const targets = byPlugin.get(dep) ?? byKind.get(dep);
        if (targets?.length) {
          for (const id of targets) if (id !== n.id) deps.add(id);
        } else
          diagnostics.push({
            code: "unknown_dependency",
            message: `Producer "${n.pluginId}" declares unknown dependency "${dep}"`,
            nodeId: n.id,
            producerIds: [n.pluginId],
          });
      }
    }
    // Gap nodes run after specialized nodes of the same plan unless they are the only ones.
    if (n.reason === "gap" && n.kind === "*") {
      for (const other of rawNodes)
        if (other.id !== n.id && other.reason !== "gap" && other.status !== "skipped") deps.add(other.id);
    }
    const parents = planParentGroups(n, groups[n.kind] ?? [], byKind, deps, diagnostics);
    if (parents.message)
      return Object.freeze({ ...n, status: "skipped", skipReason: "dependency_unavailable", error: parents.message });
    const alternatives = parents.alternatives ?? [];
    return withDependencies(n, deps, alternatives);
  });
  diagnostics.push(...detectCycles(nodes));
  if (nodes.some((n) => n.dependsOnAny) && !diagnostics.some((d) => d.code === "cycle")) {
    const reachable = new Set(nodes.filter((n) => n.status === "skipped").map((n) => n.id));
    let size: number;
    do {
      size = reachable.size;
      for (const n of nodes) {
        if (
          n.dependsOn.every((id) => reachable.has(id)) &&
          (n.dependsOnAny ?? []).every((group) => group.some((id) => reachable.has(id)))
        )
          reachable.add(n.id);
      }
    } while (size !== reachable.size);
    const blocked = nodes.filter((n) => !reachable.has(n.id));
    const first = blocked[0];
    if (first)
      diagnostics.push({
        code: "cycle",
        nodeId: first.id,
        message: `Cyclic parent dependencies block ${blocked.map((n) => n.id).join(", ")}`,
      });
  }
  const blockedByAi = opts.aiAvailable === undefined ? undefined : checkAiRequirement(nodes, opts.aiAvailable);
  if (blockedByAi)
    diagnostics.push({
      code: "requires_ai",
      message: blockedByAi.message,
      ...(blockedByAi.nodeIds[0] ? { nodeId: blockedByAi.nodeIds[0] } : {}),
    });
  const uniq = (fn: (s: F.FillProducerDescriptor) => readonly string[]) =>
    Object.freeze([...new Set(descriptors.flatMap(fn))].sort());
  return Object.freeze({
    nodes: Object.freeze(nodes),
    producers: descriptors,
    skipped: Object.freeze(skipped),
    diagnostics: Object.freeze(diagnostics),
    availableKinds: uniq((s) => s.availableKinds),
    disabledKinds: uniq((s) => s.disabledKinds),
    ...(blockedByAi ? { blockedByAi } : {}),
  });
}
export const buildPlan = (
  ps: readonly AnyProducer[],
  active: ReadonlySet<string>,
  ids?: readonly string[],
  kinds?: readonly string[],
  requiredOwners?: Readonly<Record<string, string | readonly string[]>>,
  aiAvailable?: boolean,
  assignments?: Readonly<Record<string, string>>,
) =>
  buildDagPlan(ps, active, {
    ...(ids ? { producerIds: ids } : {}),
    ...(kinds ? { kinds } : {}),
    ...(requiredOwners ? { requiredOwners } : {}),
    ...(assignments ? { assignments } : {}),
    ...(aiAvailable !== undefined ? { aiAvailable } : {}),
  });
export const fillRefKey = (kind: string, ref: string): string => JSON.stringify([kind, ref]);
export function splitIntents(intents: readonly F.FillIntent[]) {
  const [es, rs] = [new Map<string, F.FillEntityIntent>(), new Map<string, F.FillRelationIntent>()];
  for (const i of intents)
    if (i.intent === "entity") es.set(fillRefKey(i.entityKind, i.ref), i);
    else rs.set(`${i.relationType}:${i.fromRef}:${i.toRef}`, i);
  return { entities: [...es.values()], relations: [...rs.values()] };
}
type PS = F.FillProducerReport["status"];
export const resolveFillOutcome = (unknown: boolean, written: number, cancelled: boolean): F.FillOutcome =>
  unknown ? "unknown" : written > 0 ? "committed" : cancelled ? "rolled_back" : "committed";
const producerStatus = (o: F.FillOutcome, p: number, s: number, err?: string, written = 0): PS =>
  o === "rolled_back"
    ? "cancelled"
    : err !== undefined
      ? written > 0
        ? "partial"
        : "failed"
      : o === "unknown" || p > 0 || s > 0
        ? "partial"
        : "completed";
type RIn = {
  nodesWritten: number;
  edgesWritten: number;
  skippedKinds: Iterable<string>;
  problems: readonly F.FillProblem[];
  hasUnknown: boolean;
  cancelled: boolean;
  commitSha: string;
  error?: string;
};
export function buildProducerReport(p: AnyProducer, c: RIn): ExecResult {
  const outcome = resolveFillOutcome(c.hasUnknown, c.nodesWritten + c.edgesWritten, c.cancelled);
  const status = producerStatus(
    outcome,
    c.problems.length,
    [...c.skippedKinds].length,
    c.error,
    c.nodesWritten + c.edgesWritten,
  );
  const skippedKinds = Object.freeze([...c.skippedKinds].sort());
  const head = { producerId: p.id, coverage: p.coverage, status };
  const counts = { nodes: c.nodesWritten, edges: c.edgesWritten, skippedKinds, problems: Object.freeze(c.problems) };
  const report = Object.freeze(c.error === undefined ? { ...head, ...counts } : { ...head, ...counts, error: c.error });
  return { report, commitSha: c.commitSha, outcome };
}
type RunAcc = { nodes: number; edges: number; sha: string; unknown: boolean; cancelled: boolean };
export const createRunAcc = (sha: string): RunAcc => ({ nodes: 0, edges: 0, sha, unknown: false, cancelled: false });
export function recordExecResult(
  acc: RunAcc,
  r: ExecResult,
  reports: F.FillProducerReport[],
  problems: F.FillProblem[],
  aborted: boolean,
): boolean {
  reports.push(r.report);
  problems.push(...r.report.problems);
  acc.sha ||= r.commitSha;
  acc.nodes += r.report.nodes;
  acc.edges += r.report.edges;
  acc.unknown ||= r.outcome === "unknown";
  acc.cancelled ||= r.outcome === "rolled_back" || aborted;
  return acc.unknown || acc.cancelled;
}
export function buildRunReport(
  runId: string,
  acc: RunAcc,
  status: F.FillRunReport["status"],
  startedAt: string,
  finishedAt: string,
  producers: readonly F.FillProducerReport[],
  problems: readonly F.FillProblem[],
  usage?: F.FillUsage,
  extra?: Pick<F.FillRunReport, "nodes" | "counters" | "sources" | "diagnostics" | "actions">,
): F.FillRunReport {
  const outcome = resolveFillOutcome(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  const skippedKinds = Object.freeze([...new Set(producers.flatMap((r) => r.skippedKinds))].sort());
  const meta = { runId, status, commitSha: acc.sha, outcome, nodesWritten: acc.nodes, edgesWritten: acc.edges };
  return Object.freeze({
    ...meta,
    ...(usage ? { usage } : {}),
    ...extra,
    startedAt,
    finishedAt,
    skippedKinds,
    producers: Object.freeze(producers),
    problems: Object.freeze(problems),
  });
}
export type WriteTracker = {
  producer: AnyProducer;
  reqPrefix: string;
  problems: F.FillProblem[];
  skippedKinds: Set<string>;
  seenMsgs: Set<string>;
  seq: number;
  hasUnknown: boolean;
  cancelled: boolean;
  stopped: boolean;
  nodesWritten: number;
  edgesWritten: number;
};
export const makeTracker = (
  producer: AnyProducer,
  reqPrefix: string,
  init: readonly F.FillProblem[],
): WriteTracker => ({
  producer,
  reqPrefix,
  problems: [...init],
  skippedKinds: new Set(),
  seenMsgs: new Set(),
  seq: 0,
  hasUnknown: false,
  cancelled: false,
  stopped: false,
  nodesWritten: 0,
  edgesWritten: 0,
});
type Loc = { path?: string; line?: number };
export const noteProblem = (t: WriteTracker, message: string, key = message, loc?: Loc): void => {
  if (t.seenMsgs.has(key)) return;
  t.seenMsgs.add(key);
  t.problems.push({ producerId: t.producer.id, ...loc, message });
};
export const recordWriteOutcome = (t: WriteTracker, outcome: F.FillOutcome, changed: boolean | undefined): boolean => {
  if (outcome === "committed" && changed !== undefined) return changed;
  if (outcome === "rolled_back") t.cancelled = true;
  else {
    t.hasUnknown = true;
    noteProblem(t, "Write change count could not be confirmed");
  }
  return ((t.stopped = true), false);
};
export function failProducerResult(p: AnyProducer, req: string, msg: string, cancelled: boolean): ExecResult {
  const t = makeTracker(p, req, cancelled && msg === "Cancelled" ? [] : [{ producerId: p.id, message: msg }]);
  t.cancelled = cancelled;
  return buildProducerReport(p, { ...t, commitSha: "", error: msg });
}
const addTokens = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
export function addUsage(a: F.FillUsage | undefined, b: F.FillUsage): F.FillUsage {
  if (!a) return b;
  const totalTokens = addTokens(a.totalTokens, b.totalTokens);
  const status =
    totalTokens === null ? "unknown" : a.status === "complete" && b.status === "complete" ? "complete" : "partial";
  const byModel = [...(a.byModel ?? []), ...(b.byModel ?? [])];
  const budget = b.budget ?? a.budget;
  const cost =
    a.cost === undefined && b.cost === undefined
      ? undefined
      : a.cost === null || b.cost === null
        ? null
        : (a.cost ?? 0) + (b.cost ?? 0);
  return {
    totalTokens,
    status,
    ...(byModel.length ? { byModel } : {}),
    ...(budget ? { budget } : {}),
    ...(cost !== undefined ? { cost } : {}),
  };
}
