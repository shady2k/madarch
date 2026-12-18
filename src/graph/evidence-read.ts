/** Evidence proof uses retained graph values only; it never opens a source path. */
import { withSpan } from '../obs/trace.js';
import type { SqlExecutor } from '../sql-driver.js';
import type { GraphContract, VertexContract } from './contract.js';
import { loadAssertions } from './assertion-read.js';
import { assertionStreamKey, selectAssertions, type AssertionRow } from './assertion-selection.js';
import { validateEvidenceLocator } from './evidence-locator.js';
import { sha256Hex } from './digest.js';

export interface EvidenceState {
  readonly historicalValidity: 'valid' | 'invalid' | 'unknown';
  readonly currentApplicability: 'current' | 'stale' | 'ended' | 'unknown';
  readonly availability: 'available' | 'unavailable' | 'unknown';
  readonly issues: readonly string[];
}

export type EvidenceSelector = Parameters<typeof selectAssertions>[1];
export interface EvidenceAssertion {
  readonly operation: 'assert' | 'retract';
  readonly validTo: string | null;
}

/** The producer's declared support, already selected in the reader's context. No guessed role. */
export interface EvidenceSupport {
  readonly currentApplicability: 'current' | 'stale' | 'unknown';
  readonly issues?: readonly string[];
}

/** The catalogue explicitly declares the support relation and its source endpoint. */
export interface EvidenceSupportRoles {
  readonly edgeKind: string;
  readonly direction: 'from' | 'to';
}

function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
}

type TargetSupportResolver = (
  locator: Readonly<Record<string, unknown>> | null,
  includeMixedSupportTargets?: boolean,
  supportEdgeId?: string | null,
) => EvidenceSupport;

interface TargetSupportDetail {
  readonly resolver: TargetSupportResolver;
  readonly hasPathDispatch: boolean;
  readonly nonPathSupport: 'current' | 'stale' | 'unknown';
  readonly activePaths: readonly string[];
  readonly stalePaths: readonly string[];
  readonly unknownPaths: readonly string[];
  readonly activeEdgeIds: readonly string[];
  readonly staleEdgeIds: readonly string[];
  readonly unknownEdgeIds: readonly string[];
}

const plainSupportDetail = (support: EvidenceSupport | undefined): TargetSupportDetail => ({
  resolver: () => support as EvidenceSupport,
  hasPathDispatch: false,
  nonPathSupport: support?.currentApplicability ?? 'unknown',
  activePaths: [],
  stalePaths: [],
  unknownPaths: [],
  activeEdgeIds: [],
  staleEdgeIds: [],
  unknownEdgeIds: [],
});

function edgeKnownInSlice(rows: readonly AssertionRow[], selector: EvidenceSelector): boolean {
  const validAt = Date.parse(selector.validAt);
  const recordedAt = Date.parse(selector.recordedAt);
  const streams = new Map<string, AssertionRow[]>();
  for (const row of rows) {
    if (!selector.contexts.includes(row.context) || Date.parse(row.recordedAt) > recordedAt) continue;
    const through = selector.contextRecordedThrough?.[row.context];
    if (through != null && row.recordedSequence > BigInt(through)) continue;
    const key = assertionStreamKey(row);
    const stream = streams.get(key);
    if (stream === undefined) streams.set(key, [row]);
    else stream.push(row);
  }
  for (const stream of streams.values()) {
    const nearest = Math.min(...stream.map(row => selector.contexts.indexOf(row.context)));
    if (stream.some(row => selector.contexts.indexOf(row.context) === nearest && Date.parse(row.validFrom) <= validAt)) {
      return true;
    }
  }
  return false;
}

async function readSupportDetails(
  tx: SqlExecutor, contract: GraphContract, targets: readonly { id: string }[],
  selector: EvidenceSelector, roles: EvidenceSupportRoles, boundEdgeIds: readonly string[] = [],
): Promise<Map<string, TargetSupportDetail>> {
  return await withSpan('graph.evidence.support', {}, async () => {
    const result = new Map<string, TargetSupportDetail>();
    if (!contract.edge.some(edge => edge.name === roles.edgeKind)) {
      const undeclared: EvidenceSupport = { currentApplicability: 'unknown', issues: [`${import.meta.path}:37: evidence support relation is not declared`] };
      return new Map(targets.map(target => [target.id, plainSupportDetail(undeclared)]));
    }
    if (targets.length === 0) return result;
    const here = roles.direction === 'from' ? 'from_node' : 'to_node';
    const there = roles.direction === 'from' ? 'to_node' : 'from_node';
    const targetIds = new Set(targets.map(target => target.id));
    const boundIds = [...new Set(boundEdgeIds.filter(id => id.length > 0))];
    const rows = (await tx.query<{ target_id: string; edge_id: string; edge_kind: string; source_id: string; kind: string; source_key: Record<string, unknown> }>(
      `SELECT e.${here}::text AS target_id,e.id::text AS edge_id,ek.name AS edge_kind,n.id::text AS source_id,k.name AS kind,n.key AS source_key
       FROM edge e JOIN entity ek ON ek.id=e.entity_id JOIN node n ON n.id=e.${there} JOIN entity k ON k.id=n.entity_id
       WHERE (e.${here}=ANY($1::bigint[]) AND ek.name=$2) OR e.id=ANY($3::bigint[])`,
      [targets.map(target => target.id), roles.edgeKind, boundIds])).rows;
    const rowByEdgeId = new Map(rows.map(row => [row.edge_id, row]));
    const matchingKindRows = rows.filter(row => row.edge_kind === roles.edgeKind && targetIds.has(row.target_id));
    const sourceIds = [...new Set(matchingKindRows.map(row => row.source_id))];
    const siblings = sourceIds.length === 0 ? [] : (await tx.query<{ id: string; source_id: string }>(
      `SELECT e.id::text AS id,e.${there}::text AS source_id FROM edge e JOIN entity k ON k.id=e.entity_id WHERE e.${there}=ANY($1::bigint[]) AND k.name=$2`,
      [sourceIds, roles.edgeKind])).rows;
    const assertions = groupBy(await loadAssertions(tx, 'edge', roles.edgeKind, ['$exists'], siblings.map(row => Number(row.id)), undefined, 'values'), row => row.subjectId);
    // An edge introduced after the selected slice has no slice-visible assertions yet and must not appear retired.
    const knownSiblings = siblings.filter(edge => edgeKnownInSlice(assertions.get(Number(edge.id)) ?? [], selector));
    const edgeStates = new Map(knownSiblings.map(edge => [edge.id, selectAssertions(assertions.get(Number(edge.id)) ?? [], selector)]));
    const sourceEdges = groupBy(knownSiblings, edge => edge.source_id);
    const knownMatchingRows = matchingKindRows.filter(row => edgeStates.has(row.edge_id));
    const targetEdges = groupBy(knownMatchingRows, row => row.target_id);
    const sources = new Map<string, boolean>();
    for (const [kind, links] of groupBy(knownMatchingRows, row => row.kind)) {
      const ids = [...new Set(links.map(row => Number(row.source_id)))];
      const sourceAssertions = groupBy(await loadAssertions(tx, 'vertex', kind, ['$exists'], ids, undefined, 'values'), row => row.subjectId);
      for (const id of ids) {
        const selection = selectAssertions(sourceAssertions.get(id) ?? [], selector);
        sources.set(String(id), !selection.contested && selection.selected?.value === true);
      }
    }
    type RowResult =
      | { readonly kind: 'active' }
      | { readonly kind: 'retired' }
      | { readonly kind: 'unavailable'; readonly issue: string }
      | { readonly kind: 'contested'; readonly issue: string };
    const evaluateRow = (row: (typeof matchingKindRows)[number]): RowResult => {
      const state = edgeStates.get(row.edge_id);
      if (state === undefined) return { kind: 'unavailable', issue: `${import.meta.path}:57: source support is unavailable in this context` };
      if (state.contested) return { kind: 'contested', issue: `${import.meta.path}:57: evidence support is contested` };
      if (state.selected?.value !== true) return { kind: 'retired' };
      if (sources.get(row.source_id) !== true) {
        return { kind: 'unavailable', issue: `${import.meta.path}:62: source support is unavailable in this context` };
      }
      const family = (sourceEdges.get(row.source_id) ?? []).map(edge => edgeStates.get(edge.id)!);
      if (family.some(selection => selection.contested)) {
        return { kind: 'contested', issue: `${import.meta.path}:57: source support is contested` };
      }
      if (family.filter(selection => selection.selected?.value === true).length !== 1) {
        return { kind: 'contested', issue: `${import.meta.path}:57: source has several selected immutable support targets` };
      }
      return { kind: 'active' };
    };
    const resolveBound = (targetId: string, supportEdgeId: string): EvidenceSupport => {
      const boundRow = rowByEdgeId.get(supportEdgeId);
      if (boundRow === undefined || boundRow.edge_kind !== roles.edgeKind || boundRow.target_id !== targetId) {
        return { currentApplicability: 'unknown', issues: [`${import.meta.path}:62: bound evidence support edge is missing or belongs to another target`] };
      }
      const outcome = evaluateRow(boundRow);
      return outcome.kind === 'active' ? { currentApplicability: 'current' }
        : outcome.kind === 'retired' ? { currentApplicability: 'stale' }
        : { currentApplicability: 'unknown', issues: [outcome.issue] };
    };
    const evaluateCandidates = (subset: readonly (typeof matchingKindRows)[number][]): EvidenceSupport => {
      if (subset.length === 0) {
        return { currentApplicability: 'unknown', issues: [`${import.meta.path}:62: source support is unavailable in this context`] };
      }
      const outcomes = subset.map(evaluateRow);
      const contested = outcomes.find((outcome): outcome is Extract<RowResult, { kind: 'contested' }> => outcome.kind === 'contested');
      if (contested !== undefined) return { currentApplicability: 'unknown', issues: [contested.issue] };
      let active = 0, retired = 0;
      const unavailableIssues: string[] = [];
      for (const outcome of outcomes) {
        if (outcome.kind === 'active') active += 1;
        else if (outcome.kind === 'retired') retired += 1;
        else unavailableIssues.push(outcome.issue);
      }
      if (active > 0 && retired === 0 && unavailableIssues.length === 0) return { currentApplicability: 'current' };
      if (retired > 0 && active === 0 && unavailableIssues.length === 0) return { currentApplicability: 'stale' };
      if (unavailableIssues.length > 0 && active === 0 && retired === 0) {
        return { currentApplicability: 'unknown', issues: [unavailableIssues[0]!] };
      }
      return {
        currentApplicability: 'unknown',
        issues: [`${import.meta.path}:120: evidence support is indistinguishable across sources and requires re-verification`],
      };
    };
    for (const target of targets) {
      const own = targetEdges.get(target.id) ?? [];
      if (own.length === 0) {
        const missing: EvidenceSupport = { currentApplicability: 'unknown', issues: [`${import.meta.path}:42: evidence has no declared source support`] };
        result.set(target.id, {
          ...plainSupportDetail(missing),
          resolver: (_locator, _includeMixed, supportEdgeId) =>
            typeof supportEdgeId === 'string' && supportEdgeId.length > 0 ? resolveBound(target.id, supportEdgeId) : missing,
        });
        continue;
      }
      const ownOutcomes = own.map(evaluateRow);
      const hasActive = ownOutcomes.some(outcome => outcome.kind === 'active');
      const hasContested = ownOutcomes.some(outcome => outcome.kind === 'contested');
      const hasLoss = ownOutcomes.some(outcome => outcome.kind === 'retired' || outcome.kind === 'unavailable');
      const hasMixedLoss = hasActive && !hasContested && hasLoss;
      const overall = evaluateCandidates(own);
      const hasPathSources = own.some(row => typeof row.source_key?.['path'] === 'string');
      const activeEdgeIds: string[] = [];
      const staleEdgeIds: string[] = [];
      const unknownEdgeIds: string[] = [];
      for (let i = 0; i < own.length; i += 1) {
        const edgeId = own[i]!.edge_id;
        const kind = ownOutcomes[i]!.kind;
        if (kind === 'active') activeEdgeIds.push(edgeId);
        else if (kind === 'retired') staleEdgeIds.push(edgeId);
        else unknownEdgeIds.push(edgeId);
      }
      const hasPathDispatch = hasPathSources;
      const activePaths: string[] = [];
      const stalePaths: string[] = [];
      const unknownPaths: string[] = [];
      let nonPathSupport: 'current' | 'stale' | 'unknown' = overall.currentApplicability;
      if (hasPathDispatch) {
        const byPath = new Map<string, typeof own>();
        const nonPath: typeof own = [];
        for (const row of own) {
          const path = row.source_key?.['path'];
          if (typeof path === 'string') {
            const list = byPath.get(path);
            if (list === undefined) byPath.set(path, [row]);
            else list.push(row);
          } else {
            nonPath.push(row);
          }
        }
        for (const [path, matching] of byPath) {
          const app = evaluateCandidates(matching).currentApplicability;
          if (app === 'current') activePaths.push(path);
          else if (app === 'stale') stalePaths.push(path);
          else unknownPaths.push(path);
        }
        nonPathSupport = hasActive
          ? (nonPath.length > 0 ? evaluateCandidates(nonPath).currentApplicability : 'unknown')
          : overall.currentApplicability;
      }
      result.set(target.id, {
        hasPathDispatch,
        nonPathSupport,
        activePaths,
        stalePaths,
        unknownPaths,
        activeEdgeIds,
        staleEdgeIds,
        unknownEdgeIds,
        resolver: (locator, includeMixedSupportTargets, supportEdgeId) => {
          if (typeof supportEdgeId === 'string' && supportEdgeId.length > 0) {
            return resolveBound(target.id, supportEdgeId);
          }
          if (includeMixedSupportTargets === true && locator === null && hasMixedLoss) {
            return { currentApplicability: 'stale' };
          }
          const citedPath = locator !== null && typeof locator['path'] === 'string' ? locator['path'] : undefined;
          if (citedPath !== undefined && hasPathSources) {
            const matching = own.filter(row => row.source_key?.['path'] === citedPath);
            if (matching.length > 0) return evaluateCandidates(matching);
            if (hasActive) {
              const nonPath = own.filter(row => typeof row.source_key?.['path'] !== 'string');
              if (nonPath.length > 0) return evaluateCandidates(nonPath);
              return { currentApplicability: 'unknown', issues: [`${import.meta.path}:62: source support is unavailable in this context`] };
            }
          }
          return overall;
        },
      });
    }
    return result;
  });
}

export interface EvidenceProof {
  readonly immutable: boolean;
  readonly digestAlgorithm?: 'sha256';
  readonly content: unknown;
  readonly digest: unknown;
  readonly locator: Readonly<Record<string, unknown>> | null;
  readonly validAt: string;
  readonly assertion: EvidenceAssertion;
  readonly support?: EvidenceSupport;
  readonly issues?: readonly string[];
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && [...value].every(char => '0123456789abcdef'.includes(char));
}

/** Offsets count code points; line bounds follow the writer's newline-split count. */
function spanProof(content: string, locator: Readonly<Record<string, unknown>>, issues: string[]): 'valid' | 'invalid' | 'unknown' {
  let unknown = false;
  const incomplete = (message: string): void => { issues.push(`${import.meta.path}:52: ${message}`); unknown = true; };
  const invalid = (message: string): 'invalid' => { issues.push(`${import.meta.path}:53: ${message}`); return 'invalid'; };
  const start = locator['start'], end = locator['end'];
  if (start !== undefined || end !== undefined) {
    if (typeof start !== 'number' || typeof end !== 'number') incomplete('span requires both start and end');
    else if (end > [...content].length) return invalid('span exceeds retained content');
  }
  const lineStart = locator['lineStart'], lineEnd = locator['lineEnd'];
  const columnStart = locator['columnStart'], columnEnd = locator['columnEnd'];
  if (lineStart !== undefined || lineEnd !== undefined || columnStart !== undefined || columnEnd !== undefined) {
    if (typeof lineStart !== 'number' || typeof lineEnd !== 'number') incomplete('line span requires both lineStart and lineEnd');
    else {
      const lines = content.split('\n');
      if (lineEnd > lines.length) return invalid('line span exceeds retained content');
      if (columnStart !== undefined || columnEnd !== undefined) incomplete('column indexing is not declared by the locator contract');
    }
  }
  return unknown ? 'unknown' : 'valid';
}

/** Schema invariant (`src/graph/value-validation.ts`, `src/product/manifest/kinds.ts`, `src/plugin/protocol.ts`): `contentField` is declared exactly when `digestAlgorithm: 'sha256'` is, so a target without the algorithm carries identity alone. */
function identityTarget(metadata: VertexContract['evidence']): boolean {
  return metadata?.immutable === true && metadata.digestAlgorithm === undefined;
}

/** Independent dimensions: a stale source does not invalidate a retained historical snapshot. */
export function evaluateEvidenceState(proof: EvidenceProof): EvidenceState {
  const issues = [...(proof.issues ?? [])];
  const issue = (message: string): void => { issues.push(`${import.meta.path}:79: ${message}`); };
  let historicalValidity: EvidenceState['historicalValidity'] = 'unknown';
  let locatorValid = true;
  if (proof.locator !== null) {
    try { validateEvidenceLocator(proof.locator); } catch (error) {
      locatorValid = false;
      historicalValidity = 'invalid';
      issues.push(error instanceof Error ? error.message : String(error));
    }
  }
  // The key digest is not a content digest, so only a target that retains bytes proves them against sha256.
  const identityOnly = proof.immutable && proof.digestAlgorithm === undefined;
  const availability: EvidenceState['availability'] = identityOnly || typeof proof.content === 'string' ? 'available' : 'unavailable';
  if (!proof.immutable) issue('target contract does not declare immutable evidence');
  if (!identityOnly && availability === 'unavailable') issue('retained content is unavailable');
  if (!identityOnly && !isDigest(proof.digest)) {
    issue('declared SHA-256 digest is unavailable or malformed');
    if (proof.immutable && typeof proof.content === 'string' && proof.digest !== undefined && proof.digest !== null) historicalValidity = 'invalid';
  }
  if (locatorValid && proof.immutable && proof.digestAlgorithm === 'sha256' && typeof proof.content === 'string' && isDigest(proof.digest)) {
    if (sha256Hex(Buffer.from(proof.content, 'utf8')) !== proof.digest) {
      historicalValidity = 'invalid';
      issue('retained content does not match its declared SHA-256 digest');
    } else if (proof.locator !== null && proof.locator['digest'] !== undefined && proof.locator['digest'] !== proof.digest) {
      historicalValidity = 'invalid';
      issue('locator digest does not match retained target digest');
    } else historicalValidity = proof.locator === null ? 'valid' : spanProof(proof.content, proof.locator, issues);
  }
  if (typeof proof.content === 'string' && proof.digestAlgorithm === undefined) issue('content digest algorithm is not declared');
  let currentApplicability: EvidenceState['currentApplicability'] = 'unknown';
  if (proof.assertion.operation === 'retract' || (proof.assertion.validTo !== null && Date.parse(proof.assertion.validTo) <= Date.parse(proof.validAt))) currentApplicability = 'ended';
  else if (proof.support !== undefined) { currentApplicability = proof.support.currentApplicability; issues.push(...(proof.support.issues ?? [])); }
  else issue('current support digest is unavailable; no applicability proof');
  return { historicalValidity, currentApplicability, availability, issues };
}

export interface EvidenceRequest {
  readonly targetUid: string;
  readonly locator: Readonly<Record<string, unknown>> | null;
  readonly assertion: EvidenceAssertion;
  readonly supportEdgeId?: string | null;
}

/** Retained target identities, fields and source support are loaded once per actual kind. */
export async function readEvidenceStates(
  tx: SqlExecutor, contract: GraphContract, requests: readonly EvidenceRequest[],
  selector: EvidenceSelector, support?: EvidenceSupport | EvidenceSupportRoles,
  options?: { readonly includeMixedSupportTargets?: boolean },
): Promise<EvidenceState[]> {
  return await withSpan('graph.evidence.states', {}, async () => {
    if (requests.length === 0) return [];
    const targets = (await tx.query<{ id: string; uid: string; kind: string; key: Record<string, unknown> }>(
      `SELECT n.id::text AS id,n.uid::text AS uid,k.name AS kind,n.key FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[])`,
      [[...new Set(requests.map(request => request.targetUid))]])).rows;
    const values = new Map(targets.map(target => [target.uid, { ...target.key }]));
    const byUid = new Map(targets.map(target => [target.uid, target]));
    const declarations = new Map(contract.vertex.map(kind => [kind.name, kind]));
    const issues = new Map(targets.map(target => [target.uid, [] as string[]]));
    const identitySupports = new Map<string, EvidenceSupport>();
    for (const [kind, subjects] of groupBy(targets, target => target.kind)) {
      const declaration = declarations.get(kind);
      if (declaration === undefined) continue;
      const metadata = declaration.evidence;
      const identity = identityTarget(metadata);
      const fields = [...new Set([metadata?.digestField, metadata?.contentField].filter((field): field is string => field !== undefined && !declaration.key.includes(field)))];
      const assertions = groupBy(await loadAssertions(tx, 'vertex', kind, identity ? [...fields, '$exists'] : fields, subjects.map(target => Number(target.id)), undefined, 'values'), row => row.subjectId);
      for (const target of subjects) for (const field of fields) {
        const selection = selectAssertions((assertions.get(Number(target.id)) ?? []).filter(row => row.property === field), selector);
        if (selection.contested) issues.get(target.uid)!.push(`${import.meta.path}:121: evidence field ${field} is contested`);
        else if (selection.selected !== null) values.get(target.uid)![field] = selection.selected.value;
      }
      if (!identity) continue;
      // An identity target has no declared support relation: its own existence is the support the producer states.
      for (const target of subjects) {
        const selection = selectAssertions(assertions.get(Number(target.id)) ?? [], selector);
        identitySupports.set(target.id, selection.contested
          ? { currentApplicability: 'unknown', issues: [`${import.meta.path}:203: evidence target existence is contested`] }
          : selection.selected?.value === true ? { currentApplicability: 'current' }
          : { currentApplicability: 'stale', issues: [`${import.meta.path}:205: evidence target is withdrawn in this context`] });
      }
    }
    const contentTargets = targets.filter(target => !identitySupports.has(target.id));
    const boundEdgeIds = [...new Set(requests.flatMap(request =>
      typeof request.supportEdgeId === 'string' && request.supportEdgeId.length > 0 ? [request.supportEdgeId] : []))];
    const supports = support !== undefined && 'edgeKind' in support
      ? await readSupportDetails(tx, contract, contentTargets, selector, support, boundEdgeIds)
      : new Map<string, TargetSupportDetail>(contentTargets.map(target => [target.id, plainSupportDetail(support as EvidenceSupport)]));
    return requests.map(request => {
      const target = byUid.get(request.targetUid);
      const metadata = target === undefined ? undefined : declarations.get(target.kind)?.evidence;
      const own = values.get(request.targetUid) ?? {};
      const detail = target === undefined ? undefined : supports.get(target.id);
      const identitySupport = target === undefined ? undefined : identitySupports.get(target.id);
      const hasBoundEdge = typeof request.supportEdgeId === 'string' && request.supportEdgeId.length > 0;
      const selectedSupport = target === undefined ? undefined
        : identitySupport !== undefined
          ? (hasBoundEdge
            ? { currentApplicability: 'unknown' as const, issues: [`${import.meta.path}:260: bound evidence support edge is missing or belongs to another target`] }
            : identitySupport)
          : (support === undefined ? undefined : detail?.resolver(request.locator, options?.includeMixedSupportTargets, request.supportEdgeId));
      return evaluateEvidenceState({ immutable: metadata?.immutable === true, ...(metadata?.digestAlgorithm === undefined ? {} : { digestAlgorithm: metadata.digestAlgorithm }),
        content: metadata?.contentField === undefined ? undefined : own[metadata.contentField],
        digest: metadata?.digestField === undefined ? undefined : own[metadata.digestField],
        locator: request.locator, validAt: selector.validAt, assertion: request.assertion,
        ...(selectedSupport === undefined ? {} : { support: selectedSupport }),
        issues: target === undefined ? [`${import.meta.path}:115: retained target identity is unavailable: ${request.targetUid}`] : issues.get(target.uid) });
    });
  });
}

export interface EvidenceTargetProfile {
  readonly targetId: string;
  readonly targetUid: string;
  readonly targetKind: string;
  readonly baseSupport: 'current' | 'stale' | 'unknown';
  readonly targetUnavailable: boolean;
  readonly targetInvalid: boolean;
  readonly hasPathDispatch: boolean;
  readonly nonPathSupport: 'current' | 'stale' | 'unknown';
  readonly activePaths: readonly string[];
  readonly stalePaths: readonly string[];
  readonly unknownPaths: readonly string[];
  readonly activeEdgeIds: readonly string[];
  readonly staleEdgeIds: readonly string[];
  readonly unknownEdgeIds: readonly string[];
  readonly contentLen: number | null;
  readonly lineCount: number | null;
  readonly targetDigest: string | null;
  readonly isCurrentAvailable: boolean;
}

/** Per-target retained proof & path-support profiles so SQL can classify, aggregate and page evidence links directly. */
export async function readEvidenceTargetProfiles(
  tx: SqlExecutor,
  contract: GraphContract,
  targetUids: readonly string[],
  selector: EvidenceSelector,
  support?: EvidenceSupport | EvidenceSupportRoles,
): Promise<EvidenceTargetProfile[]> {
  return await withSpan('graph.evidence.profiles', {}, async () => {
    if (targetUids.length === 0) return [];
    const uniqueUids = [...new Set(targetUids)];
    const targets = (await tx.query<{ id: string; uid: string; kind: string; key: Record<string, unknown> }>(
      `SELECT n.id::text AS id,n.uid::text AS uid,k.name AS kind,n.key FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[])`,
      [uniqueUids])).rows;
    const values = new Map(targets.map(target => [target.uid, { ...target.key }]));
    const declarations = new Map(contract.vertex.map(kind => [kind.name, kind]));
    const issues = new Map(targets.map(target => [target.uid, [] as string[]]));
    const identitySupports = new Map<string, EvidenceSupport>();
    for (const [kind, subjects] of groupBy(targets, target => target.kind)) {
      const declaration = declarations.get(kind);
      if (declaration === undefined) continue;
      const metadata = declaration.evidence;
      const identity = identityTarget(metadata);
      const fields = [...new Set([metadata?.digestField, metadata?.contentField].filter((field): field is string => field !== undefined && !declaration.key.includes(field)))];
      const assertions = groupBy(await loadAssertions(tx, 'vertex', kind, identity ? [...fields, '$exists'] : fields, subjects.map(target => Number(target.id)), undefined, 'values'), row => row.subjectId);
      for (const target of subjects) for (const field of fields) {
        const selection = selectAssertions((assertions.get(Number(target.id)) ?? []).filter(row => row.property === field), selector);
        if (selection.contested) issues.get(target.uid)!.push(`${import.meta.path}:121: evidence field ${field} is contested`);
        else if (selection.selected !== null) values.get(target.uid)![field] = selection.selected.value;
      }
      if (!identity) continue;
      for (const target of subjects) {
        const selection = selectAssertions(assertions.get(Number(target.id)) ?? [], selector);
        identitySupports.set(target.id, selection.contested
          ? { currentApplicability: 'unknown', issues: [`${import.meta.path}:203: evidence target existence is contested`] }
          : selection.selected?.value === true ? { currentApplicability: 'current' }
          : { currentApplicability: 'stale', issues: [`${import.meta.path}:205: evidence target is withdrawn in this context`] });
      }
    }
    const contentTargets = targets.filter(target => !identitySupports.has(target.id));
    const supports = support !== undefined && 'edgeKind' in support
      ? await readSupportDetails(tx, contract, contentTargets, selector, support)
      : new Map<string, TargetSupportDetail>(contentTargets.map(target => [target.id, plainSupportDetail(support as EvidenceSupport)]));
    const openAssertion: EvidenceAssertion = { operation: 'assert', validTo: null };
    return targets.map(target => {
      const metadata = declarations.get(target.kind)?.evidence;
      const own = values.get(target.uid) ?? {};
      const detail = supports.get(target.id);
      const selectedSupport = identitySupports.get(target.id)
        ?? (support === undefined ? undefined : detail?.resolver(null, false));
      const content = metadata?.contentField === undefined ? undefined : own[metadata.contentField];
      const digest = metadata?.digestField === undefined ? undefined : own[metadata.digestField];
      const state = evaluateEvidenceState({
        immutable: metadata?.immutable === true,
        ...(metadata?.digestAlgorithm === undefined ? {} : { digestAlgorithm: metadata.digestAlgorithm }),
        content,
        digest,
        locator: null,
        validAt: selector.validAt,
        assertion: openAssertion,
        ...(selectedSupport === undefined ? {} : { support: selectedSupport }),
        issues: issues.get(target.uid),
      });
      const hasRetainedText = metadata?.immutable === true && metadata.digestAlgorithm === 'sha256' && typeof content === 'string' && isDigest(digest);
      const baseSupport: 'current' | 'stale' | 'unknown' = state.currentApplicability === 'ended' ? 'unknown' : state.currentApplicability;
      return {
        targetId: target.id,
        targetUid: target.uid,
        targetKind: target.kind,
        baseSupport,
        targetUnavailable: state.availability === 'unavailable',
        targetInvalid: state.historicalValidity === 'invalid',
        hasPathDispatch: detail?.hasPathDispatch === true,
        nonPathSupport: detail?.nonPathSupport ?? 'unknown',
        activePaths: detail?.activePaths ?? [],
        stalePaths: detail?.stalePaths ?? [],
        unknownPaths: detail?.unknownPaths ?? [],
        activeEdgeIds: detail?.activeEdgeIds ?? [],
        staleEdgeIds: detail?.staleEdgeIds ?? [],
        unknownEdgeIds: detail?.unknownEdgeIds ?? [],
        contentLen: hasRetainedText ? [...content].length : null,
        lineCount: hasRetainedText ? content.split('\n').length : null,
        targetDigest: hasRetainedText ? digest : null,
        isCurrentAvailable: state.currentApplicability === 'current' && state.availability === 'available' && state.historicalValidity !== 'invalid',
      };
    });
  });
}
