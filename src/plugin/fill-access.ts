/** Invocation boundaries derived only from the expanded output declarations. */
import type { GraphAnswerer } from './host.js';
import type { PluginFactsOperation } from './protocol.js';

import type { FillRead } from './fill-declarations.js';

/**
 * What one invocation may read and write, from its declarations alone. A declared read of an earlier version names
 * the producer whose answer the plugin wants, and is answered from that generation's own publication — the graph's
 * journal holds what it wrote — so a later pass of the graph does not change what this one read.
 */
export function pluginInvocationAccess(graph: GraphAnswerer, scope: {
  readonly location: string;
  readonly plugin: string;
  readonly output: string;
  readonly fields: readonly string[];
  readonly supportOutputs?: ReadonlyMap<string, readonly string[]>;
  readonly reads: readonly FillRead[];
  readonly edgeOnly?: boolean;
  readonly fileKind: string;
  readonly edges: readonly string[];
  readonly snapshots?: ReadonlyMap<string, import('../graph/plugin-turns.js').PluginSnapshot>;
}) {
  let violation: Error | undefined;
  const deny = (message: string): never => {
    violation ??= new Error(`${scope.location}: plugin ${scope.plugin} output ${scope.output}: ${message}`);
    throw violation;
  };
  const readOf = (kind: string): FillRead => scope.reads.find((read) => (typeof read === 'string' ? read : read.kind) === kind)
    ?? deny(`undeclared catalogue read of ${kind}; declare this input in produces[].reads and the output's derives-from`);
  const scoped: GraphAnswerer = {
    files: async (pattern, _snapshot, paths) => {
      const read = readOf(scope.fileKind);
      const snapshot = scope.snapshots?.get(scope.fileKind);
      if (typeof read !== 'string' && 'version' in read && snapshot === undefined) deny(`earlier snapshot of ${scope.fileKind} from ${read.producer} is unavailable; enable immutable versioned reads before running this output`);
      return await graph.files(pattern, snapshot, paths);
    },
    value: async (kind, key, field, keyEdges) => {
      const read = readOf(kind);
      const snapshot = scope.snapshots?.get(`${kind}.${field}`) ?? scope.snapshots?.get(kind);
      if (typeof read !== 'string' && 'version' in read && snapshot === undefined) deny(`earlier snapshot of ${kind} from ${read.producer} is unavailable; enable immutable versioned reads before running this output`);
      return await graph.value(kind, key, field, keyEdges, snapshot);
    },
    ...(graph.ownFacts === undefined ? {} : { ownFacts: async (query: Parameters<NonNullable<GraphAnswerer['ownFacts']>>[0]) => {
      const facts = await graph.ownFacts!(query);
      return { vertices: facts.vertices.filter((vertex) => scope.edgeOnly !== true && vertex.kind === scope.output).map((vertex) => ({ ...vertex,
        ...(vertex.values === undefined ? {} : { values: Object.fromEntries(Object.entries(vertex.values).filter(([field]) => scope.fields.includes(field))) }),
      })), edges: facts.edges.filter((edge) => scope.edges.includes(edge.kind)),
        ...(facts.revisions === undefined ? {} : { revisions: facts.revisions.filter((revision) => revision.subject.sort === 'vertex' ? scope.edgeOnly !== true && revision.subject.kind === scope.output : scope.edges.includes(revision.subject.kind)) }),
        // The answer states what it covered, narrowed to the same output kind and edge kinds the invocation may read.
        ...(facts.coverage === undefined ? {} : { coverage: { ...(scope.edgeOnly === true || facts.coverage.vertices === undefined ? {} : { vertices: facts.coverage.vertices }), edges: facts.coverage.edges.filter((kind) => scope.edges.includes(kind)) } }),
        ...(facts.withdrawnEvidenceTargets === undefined ? {} : { withdrawnEvidenceTargets: facts.withdrawnEvidenceTargets }),
        ...(facts.evidenceSupport === undefined ? {} : { evidenceSupport: facts.evidenceSupport }) };
    } }),
    // The host authorizes writer consistency records by graphReads, not catalogue content prerequisites.
    ...(graph.removedEnds === undefined ? {} : { removedEnds: (...args: Parameters<NonNullable<GraphAnswerer['removedEnds']>>) => graph.removedEnds!(...args) }),
    ...(graph.unevidenced === undefined ? {} : { unevidenced: (...args: Parameters<NonNullable<GraphAnswerer['unevidenced']>>) => graph.unevidenced!(...args) }),
  };
  return {
    graph: scoped,
    assertAllowed(): void { if (violation !== undefined) throw violation; },
    assertWrites(result: { readonly vertices?: Readonly<NonNullable<PluginFactsOperation['vertices']>>; readonly edges?: Readonly<NonNullable<PluginFactsOperation['edges']>>; readonly removals?: Readonly<NonNullable<PluginFactsOperation['removals']>>; readonly edgeRemovals?: Readonly<NonNullable<PluginFactsOperation['edgeRemovals']>> }): void {
      if (violation !== undefined) throw violation;
      if (scope.edgeOnly === true && ((result.vertices?.length ?? 0) > 0 || (result.removals?.length ?? 0) > 0)) deny('an edge-only output cannot write or remove vertices');
      for (const vertex of result.vertices ?? []) {
        const support = scope.supportOutputs?.get(vertex.kind);
        if (vertex.kind !== scope.output && support === undefined) deny(`write of unselected output ${vertex.kind}; this invocation selects only ${scope.output}`);
        for (const field of Object.keys(vertex.values ?? {})) {
          if (!(support ?? scope.fields).includes(field)) deny(`write of undeclared selected field ${vertex.kind}.${field}`);
        }
      }
      for (const removal of result.removals ?? []) {
        if (scope.supportOutputs?.has(removal.kind)) deny(`support output ${removal.kind} cannot be removed`);
        if (removal.kind !== scope.output) deny(`write of unselected output ${removal.kind}; this invocation selects only ${scope.output}`);
      }
      for (const edge of [...(result.edges ?? []), ...(result.edgeRemovals ?? [])]) if (!scope.edges.includes(edge.kind)) deny(`write of unselected edge ${edge.kind}`);
    },
  };
}
