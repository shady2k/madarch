/** Work rules run on admitted assertions, under the graph write lock. */
import type { SqlExecutor } from '../sql-driver.js';
import { withSpan } from '../obs/trace.js';
import { loadAssertionsBatch } from './assertion-read.js';
import type { GraphContract, StatusWorkflow } from './contract.js';
import { fieldPath, GraphRefusal } from './validation.js';
import type { AssertionInput } from './write.js';

class TransitionRefusal extends GraphRefusal {
  constructor(
    field: string,
    private readonly location: { file: string; line: number; kind: string },
    private readonly transition: { from: unknown; to: unknown },
    private readonly reason: string,
  ) {
    super(fieldPath('/values', field),
      `${location.file}:${location.line}: kind "${location.kind}", transition ${JSON.stringify(transition.from)} -> ${JSON.stringify(transition.to)}: ${reason}`,
      transition.to);
  }

  override toJSON() {
    return { ...super.toJSON(), ...this.location, transition: this.transition, reason: this.reason };
  }
}

function refuseTransition(rule: StatusWorkflow, kind: string, from: unknown, to: unknown, reason: string): never {
  throw new TransitionRefusal(rule.field, { file: rule.file, line: rule.line, kind }, { from, to }, reason);
}

export async function checkWorkRules(executor: SqlExecutor, contract: GraphContract, inputs: readonly AssertionInput[], context: number): Promise<void> {
  const transitions = inputs.flatMap(input => {
    const rule = input.sort === 'vertex' ? contract.vertex.find(kind => kind.name === input.kind)?.statusWorkflow : undefined;
    return rule?.field === input.property ? [{ rule, input }] : [];
  });
  if (transitions.length > 0) {
    const prior = await loadAssertionsBatch(executor, transitions.map(({ rule, input }) => ({
      sort: 'vertex', kind: input.kind, subjectIds: [Number(input.subjectId)], properties: [rule.field],
    })), { contexts: [context], currentStatement: true, currentValues: true, selectedOnly: true, includeEvidence: false }, 'values');
    const seen = new Set<string>();
    for (const [index, { rule, input }] of transitions.entries()) {
      const from = prior[index]!.find(row => row.selected && row.language === null)?.value ?? null;
      const to = input.operation === 'retract' ? null : input.value;
      if (input.operation === 'retract') {
        if (inputs.some(other => other.sort === 'vertex' && other.subjectId === input.subjectId && other.property === '$exists' && other.operation === 'retract')) continue;
        refuseTransition(rule, input.kind, from, to, 'the status can be withdrawn only with the entity');
      }
      if (input.language != null || input.validFrom !== undefined || input.validTo != null) {
        refuseTransition(rule, input.kind, from, to, 'a transition must be immediate and language independent');
      }
      if (seen.has(input.subjectId)) refuseTransition(rule, input.kind, from, to, 'one transition per entity is allowed in an atomic write');
      seen.add(input.subjectId);
      if (typeof to !== 'string' || !rule.statuses.includes(to)) refuseTransition(rule, input.kind, from, to, 'target status is not declared');
      if (from !== null && from !== to && !rule.transitions.some(transition => transition.from === from && transition.to === to)) {
        refuseTransition(rule, input.kind, from, to, 'transition is not declared');
      }
    }
  }

  const policies = new Map(contract.edge.flatMap(kind => kind.behaviour === undefined ? [] : [[kind.name, kind] as const]));
  const proposed = new Map(inputs.filter(input => input.sort === 'edge' && input.property === '$exists' &&
    input.operation === 'assert' && policies.has(input.kind)).map(input => [input.subjectId, input]));
  if (proposed.size === 0) return;
  const kinds = [...new Set([...proposed.values()].map(input => input.kind))];
  const ids = [...proposed.keys()];
  const rows = (await withSpan('graph.write.workLinks', { 'db.system': 'postgres' }, () => executor.query<{ id: string; kind: string; from: string; to: string }>(`
    WITH candidates AS MATERIALIZED (
      SELECT e.id, k.name AS kind, e.from_node, e.to_node
      FROM edge e JOIN entity k ON k.id=e.entity_id WHERE k.name=ANY($1::text[])
    ), grouped AS (
      SELECT kind, array_agg(id) AS ids FROM candidates GROUP BY kind
    ), active AS (
      SELECT held.id FROM grouped
      CROSS JOIN LATERAL graph_edge_active_ids_batch(grouped.kind,$3::bigint,grouped.ids,statement_timestamp(),NULL::bigint) held(id)
    )
    SELECT id::text, kind, from_node::text AS "from", to_node::text AS "to"
    FROM candidates WHERE id=ANY($2::bigint[]) OR id IN (SELECT id FROM active)
    ORDER BY kind COLLATE "C", candidates.id
  `, [kinds, ids, context]))).rows;
  for (const name of kinds) {
    const kind = policies.get(name)!;
    const outgoing = new Map<string, typeof rows>();
    const incoming = new Map<string, typeof rows>();
    const refuse = (reason: string, id: string): never => {
      throw new GraphRefusal('/edges', `relation "${kind.name}": ${reason}`, id);
    };
    for (const edge of rows) {
      if (edge.kind !== kind.name) continue;
      const from = outgoing.get(edge.from) ?? [];
      const to = incoming.get(edge.to) ?? [];
      from.push(edge);
      to.push(edge);
      outgoing.set(edge.from, from);
      incoming.set(edge.to, to);
    }
    for (const edge of rows) {
      const input = proposed.get(edge.id);
      if (edge.kind !== kind.name || input === undefined) continue;
      if (input.language != null || input.validFrom !== undefined || input.validTo != null || input.value !== true) {
        refuse('a link assertion must be immediate, language independent and true', edge.id);
      }
      if ((kind.behaviour === 'hierarchy' || kind.cardinality.to === 'one' || kind.cardinality.to === 'optional') &&
        outgoing.get(edge.from)!.length > 1) refuse('source may hold at most one outgoing link', edge.id);
      if ((kind.cardinality.from === 'one' || kind.cardinality.from === 'optional') &&
        incoming.get(edge.to)!.length > 1) refuse('target may hold at most one incoming link', edge.id);
      const seen = new Set<string>();
      const pending = [edge.to];
      while (pending.length > 0) {
        const node = pending.pop()!;
        if (node === edge.from) refuse('link would create a cycle', edge.id);
        if (seen.has(node)) continue;
        seen.add(node);
        for (const step of outgoing.get(node) ?? []) pending.push(step.to);
      }
    }
  }
}
