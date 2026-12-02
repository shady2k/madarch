import type { DatabaseOwner } from '../adapters/database-owner.js';
import { byCodePoint } from '../model/order.js';
import { withSpan } from '../obs/trace.js';
import type { SemanticBinding } from '../product/manifest/kinds.js';
import { productEntityKey, type ProductIdentity } from '../product/manifest.js';
import type { SqlExecutor } from '../sql-driver.js';
import { constitutionBindings } from './constitution-bindings.js';
import { writeContractOf } from './graph-writes.js';
import { readPublishedManifest } from './manifest-publication.js';
import { readKindsAssertions, type AssertionRecord, type AssertionRecordRequest } from './records.js';
import { withAssertionContract } from './system-contract.js';
export const INSTRUCTION_WATCH_APPLICATION = 'madarch-agent-instructions';

export function instructionKindsInclude(kinds: ReadonlySet<string>, kind: string): boolean {
  return kinds.has(kind) || kind === 'system.dispute-resolution' || kind === 'system.merge' || kind === 'system.merge-allocation';
}

/** A managed store projects its committed notifications. Standalone writers do so only for instruction facts. */
export async function needsInstructionRefresh(owner: DatabaseOwner, kind?: string): Promise<boolean> {
  return await owner.transaction('snapshot', async tx => {
    const { rows } = await withSpan('graph.instructions.watcher', {}, () => tx.query<{ watched: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1) AS watched',
      [INSTRUCTION_WATCH_APPLICATION],
    ));
    if (rows[0]?.watched) return false;
    const bindings = constitutionBindings(await readPublishedManifest(tx));
    return bindings !== undefined && (kind === undefined || instructionKindsInclude(bindings.kinds, kind));
  });
}

export interface Constitution {
  readonly kind: string;
  readonly uid: string;
  readonly body: string;
  readonly rules: readonly ConstitutionRule[];
}

interface ConstitutionRule {
  readonly kind: string;
  readonly uid: string;
  readonly name: string;
  readonly text: string;
  readonly details: readonly string[];
}

function field(record: AssertionRecord, binding: SemanticBinding, slot: string): unknown {
  const name = binding.fields[slot];
  return name === undefined ? undefined : record.key[name] ?? record.values[name];
}

function current(record: AssertionRecord, binding: SemanticBinding): boolean {
  const state = field(record, binding, 'effectiveState');
  return state == null || state === binding.values?.['effectiveState']?.['enabled'];
}

function vertex(binding: SemanticBinding, options?: Pick<AssertionRecordRequest, 'subjectIds' | 'subjectKeys'>): AssertionRecordRequest {
  return { sort: 'vertex', kind: binding.kind, fields: [...new Set(Object.values(binding.fields))], ...options };
}

type EdgeBinding = NonNullable<SemanticBinding['edges']>[string];
function edge(binding: EdgeBinding, ids: readonly number[], direction = binding.direction): AssertionRecordRequest {
  return { sort: 'edge', kind: binding.kind, fields: [], edgeEndpoints: { direction, ids } };
}

function endpoints(record: AssertionRecord, binding: EdgeBinding): { near?: number; far?: number } {
  return binding.direction === 'from' ? { near: record.from, far: record.to } : { near: record.to, far: record.from };
}

async function readConstitution(tx: SqlExecutor, identity: ProductIdentity): Promise<Constitution | undefined> {
  const manifest = await readPublishedManifest(tx);
  const bindings = constitutionBindings(manifest);
  if (manifest === undefined || bindings === undefined) return undefined;
  const { source, product, parent, links, rules } = bindings;
  const contract = withAssertionContract(writeContractOf(manifest));
  const selection = { contract, currentValues: true, includeEvidence: false };
  const declaration = manifest.kinds.get(product.kind);
  if (declaration === undefined) return undefined;
  const key = productEntityKey(identity, declaration);
  const keyed = Object.keys(key).length > 0;
  const [products = []] = await readKindsAssertions(tx, [vertex(product, keyed ? { subjectKeys: [key] } : undefined)], selection);
  const productIds = products.filter(row => keyed || field(row, product, 'workspaceName') === identity.name).map(row => row.id);
  if (productIds.length === 0) return undefined;

  const direction = parent.direction === 'from' ? 'to' : 'from';
  const [parents = []] = await readKindsAssertions(tx, [edge(parent, productIds, direction)], selection);
  const owned = parents.flatMap(record => {
    const id = endpoints(record, parent).near;
    return id === undefined ? [] : [id];
  });
  const [constitutions = []] = await readKindsAssertions(tx, [vertex(source, { subjectIds: owned })], selection);
  const active = constitutions.filter(row => current(row, source));
  if (active.length > 1) throw new Error(`${manifest.file}:${source.line}: multiple active constitutions belong to product ${JSON.stringify(identity.name)}`);
  const row = active[0];
  if (row === undefined) return undefined;
  const body = field(row, source, 'mainText');

  const [connected = []] = links === undefined ? [] : await readKindsAssertions(tx, [edge(links, [row.id])], selection);
  const ids = links === undefined ? [] : [...new Set(connected.flatMap(record => {
    const id = endpoints(record, links).far;
    return id === undefined ? [] : [id];
  }))];
  const records = ids.length === 0 ? [] : await readKindsAssertions(tx, rules.map(rule => vertex(rule, { subjectIds: ids })), selection);
  const precedence = field(row, source, 'rankList');
  const lastRank = Array.isArray(precedence) ? precedence.length : 0;
  const ranks = new Map<string, number>();
  if (Array.isArray(precedence)) precedence.forEach((entry, index) => {
    if (typeof entry === 'string' && !ranks.has(entry)) ranks.set(entry, index);
  });
  const rank = (rule: ConstitutionRule): number => Math.min(
    ranks.get(rule.name) ?? lastRank, ranks.get(`${rule.kind}:${rule.name}`) ?? lastRank,
  );
  const selected = rules.flatMap((binding, index) =>
    (records[index] ?? []).flatMap((target): ConstitutionRule[] => {
      const name = field(target, binding, 'ruleName');
      const text = field(target, binding, 'mainText');
      if (!current(target, binding) || typeof name !== 'string' || typeof text !== 'string') return [];
      const details = ['explanationText', 'consequenceText', 'scopePatterns', 'exampleText'].flatMap(slot => {
        const value = field(target, binding, slot);
        if (typeof value === 'string' && value.trim()) return [value];
        if (slot === 'scopePatterns' && Array.isArray(value) && value.length > 0) return [`Applies to ${value.join(', ')}.`];
        return [];
      });
      return [{ kind: binding.kind, uid: target.uid, name, text, details }];
    }));
  const kindOrder = rules.map(binding => binding.kind);
  selected.sort((a, b) => rank(a) - rank(b) || kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || byCodePoint(a.name, b.name));
  return { kind: source.kind, uid: row.uid, body: typeof body === 'string' ? body : '', rules: selected };
}

/** Reads one committed projection before the filesystem is touched. */
export async function projectConstitution(owner: DatabaseOwner, identity: ProductIdentity): Promise<Constitution | undefined> {
  return await owner.transaction('snapshot', tx => readConstitution(tx, identity));
}
