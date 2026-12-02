import type { DatabaseOwner } from '../adapters/database-owner.js';
import { byCodePoint } from '../model/order.js';
import type { SemanticBinding } from '../product/manifest/kinds.js';
import type { SqlExecutor } from '../sql-driver.js';
import { constitutionBindings } from './constitution-bindings.js';
import { writeContractOf } from './graph-writes.js';
import { readPublishedManifest } from './manifest-publication.js';
import { readKindsAssertions, type AssertionRecord, type AssertionRecordRequest } from './records.js';
import { withAssertionContract } from './system-contract.js';
import { acquireGraphWriteLock } from './write.js';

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
function edge(binding: EdgeBinding, ids: readonly number[]): AssertionRecordRequest {
  return { sort: 'edge', kind: binding.kind, fields: [], edgeEndpoints: { direction: binding.direction, ids } };
}

function endpoints(record: AssertionRecord, binding: EdgeBinding): { near?: number; far?: number } {
  return binding.direction === 'from' ? { near: record.from, far: record.to } : { near: record.to, far: record.from };
}

async function readConstitution(tx: SqlExecutor, productName: string): Promise<Constitution | undefined> {
  const manifest = await readPublishedManifest(tx, { currentStatement: true });
  const bindings = constitutionBindings(manifest);
  if (manifest === undefined || bindings === undefined) return undefined;
  const { source, product, workspaceName, parent, links, rules } = bindings;
  const contract = withAssertionContract(writeContractOf(manifest));
  const selection = { contract, currentStatement: true, currentValues: true, includeEvidence: false };
  const [constitutions = [], products = []] = await readKindsAssertions(tx, [
    vertex(source), vertex(product, { subjectKeys: [{ [workspaceName]: productName }] }),
  ], selection);
  const candidates = constitutions.filter(row => current(row, source));
  if (products.length === 0 || candidates.length === 0) return undefined;

  const productIds = new Set(products.map(row => row.id));
  const [parents = []] = await readKindsAssertions(tx, [edge(parent, candidates.map(row => row.id))], selection);
  const owned = new Set(parents.map(record => endpoints(record, parent))
    .filter(({ far }) => far !== undefined && productIds.has(far)).map(({ near }) => near));
  const active = candidates.filter(row => owned.has(row.id));
  if (active.length > 1) throw new Error(`${manifest.file}:${source.line}: multiple active constitutions belong to product ${JSON.stringify(productName)}`);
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

/** Serializes file publication with graph commits and with other processes projecting the same store. */
export async function projectConstitution(owner: DatabaseOwner, productName: string, publish: (constitution: Constitution | undefined) => void): Promise<void> {
  await owner.transaction('write', async tx => {
    await acquireGraphWriteLock(tx);
    publish(await readConstitution(tx, productName));
  });
}
