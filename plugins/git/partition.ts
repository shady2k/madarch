import type { Unit, UnitResult, KeyValues, EdgeResult, ExtractContext } from 'madarch-plugin-sdk';

import type { CommitPartitionData, CommitWalk, FilePeriodEdge } from './main.js';
import type { HistoryCommit } from './reader.js';

const GROUP_BYTES = 1_000_000;
const COMMIT_GROUP_BYTES = 300_000;
const FILE_GROUP_BYTES = 500_000;
const PAGE_BYTES = 500_000;
const keyOf = (key: KeyValues): string => JSON.stringify(Object.fromEntries(Object.entries(key).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));
type GitPartition = { readonly keys: KeyValues[]; readonly data?: CommitPartitionData };
type Ref = EdgeResult['from'];
const refOf = (ref: Ref): string => JSON.stringify([ref.kind, keyOf(ref.key), ref.keyEdges ?? null]);

function anchor(edge: EdgeResult, kind: string): KeyValues | undefined {
  return edge.from.kind === kind ? edge.from.key : edge.to.kind === kind ? edge.to.key : undefined;
}

function append<T>(index: Map<string, T[]>, key: string, value: T): void {
  const values = index.get(key);
  if (values === undefined) index.set(key, [value]);
  else values.push(value);
}

/** A rename needs both file identities in the same partition, including a historical name. */
function groupsOfKeys(keys: ReadonlyMap<string, KeyValues>, edges: readonly EdgeResult[], kind: string): [string, KeyValues][][] {
  const ordered = [...keys].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (kind !== 'code.file') return ordered.map(entry => [entry]);
  const components = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.from.kind !== kind || edge.to.kind !== kind) continue;
    const from = keyOf(edge.from.key), to = keyOf(edge.to.key);
    if (from === to || !keys.has(from) || !keys.has(to)) continue;
    const left = components.get(from) ?? new Set([from]);
    const right = components.get(to) ?? new Set([to]);
    if (left === right) continue;
    const [larger, smaller] = left.size >= right.size ? [left, right] : [right, left];
    for (const key of smaller) {
      larger.add(key);
      components.set(key, larger);
    }
    components.set(from, larger);
    components.set(to, larger);
  }
  const memberGroups = new Map<Set<string>, [string, KeyValues][]>();
  const groups: [string, KeyValues][][] = [];
  for (const entry of ordered) {
    const component = components.get(entry[0]);
    const existing = component === undefined ? undefined : memberGroups.get(component);
    if (existing !== undefined) {
      existing.push(entry);
    } else {
      const group = [entry];
      groups.push(group);
      if (component !== undefined) memberGroups.set(component, group);
    }
  }
  return groups;
}

/** Index each output once. A partition follows only its keys' edges and their transitive support. */
function indexOutput(result: UnitResult, unit: Unit) {
  const kind = unit.kind;
  const vertices = result.vertices ?? [];
  const edges = result.edges ?? [];
  const keys = new Map<string, KeyValues>();
  const byRef = new Map<string, number[]>();
  const primary = new Map<string, string[]>();
  const owned = new Map<string, number[]>();
  const support = new Map<string, number[]>();
  // The repository turn publishes immutable pins. Their citations do not make them desired output.
  const repositories = (unit.inputs as { repositories?: readonly { commit: string }[] }).repositories ?? [];
  const pins = new Set(kind === 'code.commit' ? repositories.map(pin => refOf({ kind, key: { hash: pin.commit } })) : []);
  const evidenceOf = (fact: { readonly evidence?: unknown }): string | undefined => {
    const evidence = fact.evidence as { target?: Ref; commit?: string } | undefined;
    if (evidence?.target === undefined) return undefined;
    const target = refOf(evidence.target);
    return pins.has(target) && evidence.commit === evidence.target.key['hash'] ? undefined : target;
  };
  const vertexEvidence = vertices.map((vertex, at) => {
    const ref = refOf(vertex);
    append(byRef, ref, at);
    if (vertex.kind === kind) {
      const key = keyOf(vertex.key);
      keys.set(key, vertex.key);
      append(primary, key, ref);
    }
    return evidenceOf(vertex);
  });
  const edgeRefs = edges.map((edge, at) => {
    const from = refOf(edge.from), to = refOf(edge.to);
    const key = anchor(edge, kind);
    if (key === undefined) {
      append(support, from, at);
      if (from !== to) append(support, to, at);
    } else append(owned, keyOf(key), at);
    return { from, to, evidence: evidenceOf(edge) };
  });

  const select = (wanted: Iterable<string>) => {
    const selectedVertices = new Set<number>();
    const selectedEdges = new Set<number>();
    const pending: string[] = [];
    const queued = new Set<string>();
    const enqueue = (ref: string | undefined): void => {
      if (ref === undefined || queued.has(ref) || !byRef.has(ref)) return;
      queued.add(ref);
      pending.push(ref);
    };
    for (const key of wanted) {
      for (const ref of primary.get(key) ?? []) enqueue(ref);
      for (const at of owned.get(key) ?? []) {
        selectedEdges.add(at);
        const edge = edges[at]!;
        const refs = edgeRefs[at]!;
        if (edge.from.kind === kind) enqueue(refs.from);
        if (edge.to.kind === kind) enqueue(refs.to);
        enqueue(refs.evidence);
      }
    }
    for (let index = 0; index < pending.length; index++) {
      const ref = pending[index]!;
      for (const at of byRef.get(ref)!) {
        if (selectedVertices.has(at)) continue;
        selectedVertices.add(at);
        enqueue(vertexEvidence[at]);
      }
      for (const at of support.get(ref) ?? []) {
        if (selectedEdges.has(at)) continue;
        selectedEdges.add(at);
        const refs = edgeRefs[at]!;
        enqueue(refs.from);
        enqueue(refs.to);
        enqueue(refs.evidence);
      }
    }
    return { vertices: selectedVertices, edges: selectedEdges };
  };
  return { keys, select };
}

/** Enumerate bounded key groups; support never becomes a partition identity. */
export function partitioned(extractOutput: (unit: Unit, context: ExtractContext, recordWalk?: (repository: string, commits: readonly HistoryCommit[]) => void) => Promise<UnitResult>) {
  let held: { identity: string; groups: GitPartition[] } | undefined;
  const prepare = async (unit: Unit, context: ExtractContext) => {
    const { keys: _keys, ...inputs } = unit.inputs as Record<string, unknown>;
    const identity = JSON.stringify([unit.kind, inputs]);
    if (held?.identity === identity) return held;
    const walks = new Map<string, CommitWalk[]>();
    const result = await extractOutput({ ...unit, inputs }, context, (repository, commits) => {
      for (const [position, { hash }] of commits.entries()) append(walks, hash, [repository, hash, position]);
    });
    // A path-limited leaf cannot see gaps elsewhere in history. Refuse the whole plan before any leaf can reconcile.
    if (unit.kind === 'code.file' && result.end.state === 'partial') throw new Error(result.end.cause);
    const { keys, select } = indexOutput(result, unit);
    const edges = result.edges ?? [];
    const periods = new Map<string, FilePeriodEdge[]>();
    if (unit.kind === 'code.commit') for (const edge of edges) {
      if (edge.kind !== 'code.file-added-in' && edge.kind !== 'code.file-removed-in') continue;
      const repository = edge.from.keyEdges?.['code.file-repository']?.key['name'];
      const path = edge.from.key['path'], hash = edge.to.key['hash'];
      if (typeof repository !== 'string' || typeof path !== 'string' || typeof hash !== 'string') throw new Error('Git file period has no repository, path or commit');
      append(periods, hash, [repository, path, edge.kind, hash]);
    }
    const all = select(keys.keys());
    const orphan = edges.find((_, at) => !all.edges.has(at));
    if (orphan !== undefined) throw new Error(`partition edge has no output identity or referenced support: ${JSON.stringify(orphan)}`);

    const base = bytesOf({ ...result, vertices: [], edges: [] });
    // Lengths of the entries with one delimiter each. The first entry in each array has no delimiter.
    const vertexBytes = (result.vertices ?? []).map(vertex => bytesOf(vertex) + 1);
    const edgeBytes = edges.map(edge => bytesOf(edge) + 1);
    const groups: KeyValues[][] = [];
    let group: KeyValues[] = [];
    let includedVertices = new Set<number>();
    let includedEdges = new Set<number>();
    let bytes = base;
    const additionalBytes = (selected: ReadonlySet<number>, included: ReadonlySet<number>, sizes: readonly number[]): number => {
      let additional = 0;
      for (const at of selected) if (!included.has(at)) additional += sizes[at]!;
      return additional > 0 && included.size === 0 ? additional - 1 : additional;
    };
    const ordered = groupsOfKeys(keys, edges, unit.kind);
    const groupBytes = unit.kind === 'code.file' ? FILE_GROUP_BYTES : unit.kind === 'code.commit' ? COMMIT_GROUP_BYTES : GROUP_BYTES;
    for (const [index, component] of ordered.entries()) {
      if (index % 256 === 0) {
        context.signal?.throwIfAborted();
        context.progress?.(index, ordered.length, 'grouping git output keys');
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      const selected = select(component.map(([identity]) => identity));
      let extra = additionalBytes(selected.vertices, includedVertices, vertexBytes) + additionalBytes(selected.edges, includedEdges, edgeBytes);
      if (group.length > 0 && bytes + extra > groupBytes) {
        groups.push(group);
        group = [];
        includedVertices = new Set();
        includedEdges = new Set();
        bytes = base;
        extra = additionalBytes(selected.vertices, includedVertices, vertexBytes) + additionalBytes(selected.edges, includedEdges, edgeBytes);
      }
      group.push(...component.map(([, key]) => key));
      bytes += extra;
      for (const at of selected.vertices) includedVertices.add(at);
      for (const at of selected.edges) includedEdges.add(at);
    }
    if (group.length > 0) groups.push(group);
    held = { identity, groups: groups.map(keys => ({
      keys, ...(walks.size === 0 ? {} : { data: {
        walks: keys.flatMap(key => walks.get(String(key['hash'])) ?? []),
        periods: keys.flatMap(key => periods.get(String(key['hash'])) ?? []),
      } }),
    })) };
    return held;
  };
  return {
    planOutput: async (unit: Unit, context: ExtractContext, cursor?: string) => {
      const output = await prepare(unit, context);
      let at = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isSafeInteger(at) || at < 0 || at > output.groups.length) throw new Error('invalid output planning cursor');
      const partitions: GitPartition[] = [];
      let bytes = 0;
      while (at < output.groups.length) {
        const group = output.groups[at]!;
        const size = bytesOf(group);
        if (partitions.length > 0 && bytes + size > PAGE_BYTES) break;
        partitions.push(group); bytes += size; at += 1;
      }
      return { partitions, ...(at < output.groups.length ? { next: String(at) } : {}) };
    },
    extract: async (unit: Unit, context: ExtractContext): Promise<UnitResult> => {
      const inputs = unit.inputs as { keys?: readonly KeyValues[] };
      const result = await extractOutput(unit, context);
      if (inputs.keys === undefined) return result;
      const selected = indexOutput(result, unit).select(inputs.keys.map(keyOf));
      return {
        ...result,
        vertices: [...selected.vertices].sort((a, b) => a - b).map(at => result.vertices![at]!),
        edges: [...selected.edges].sort((a, b) => a - b).map(at => result.edges![at]!),
      };
    },
  };
}
