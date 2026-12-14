#!/usr/bin/env bun
/** Offline maintenance for an isolated PostgreSQL product copy. The product CLI exposes no transition command. */
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { withKeyTransitionStore } from '../src/adapters/store-preparation-owner.js';
import { bindIdentityAliases } from '../src/graph/merges.js';
import { publishValidatedManifests, startupBinding, validateProductManifests } from '../src/graph/manifest-publication.js';
import { MERGE_ACTION, bindGraphProducer, registerGraphPrincipal } from '../src/graph/producer-binding.js';
import { publicationContractOf } from '../src/graph/publication-contract.js';
import { installationReadSelection, readKindAssertions } from '../src/graph/records.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { withSpan } from '../src/obs/trace.js';
import { SQL_TRANSACTION_KINDS } from '../src/sql-driver.js';

const WHERE = `${import.meta.path}:1`;
const KIND = 'doc.term';
const COLUMNS = ['id', 'uid', 'contextId', 'identityScope', 'legacyKey', 'proposedIdentifier', 'proposedUid'] as const;

async function applyOfflineKeyTransition(
  socket:string, product:string, kind:string, content:string, rows:Parameters<typeof bindIdentityAliases>[3],
):Promise<{rows:number;bindings:number;published:number}> {
  return await withSpan('maintenance.applyOfflineKeyTransition',{},async()=>{
    const check = validateProductManifests(product);
    if (!check.ok) throw new Error(check.findings.map(finding => `${finding.file}:${finding.line}: ${finding.message}`).join('\n'));
    if (!check.value) throw new Error(`${WHERE}: ${product} has no prospective catalogue`);
    const catalogue = check.value;
    const contract = publicationContractOf(catalogue.manifest);
    const scope = rows[0]?.target.scope;
    if (scope === undefined) throw new Error(`${WHERE}: the transition table has no identities`);
    if (rows.some(row => row.target.scope !== scope || row.alias.kind !== kind)) throw new Error(`${WHERE}: the table must name one product scope`);
    return await withKeyTransitionStore(socket, contract, async owner => {
      const target = { kind: 'system.content-snapshot', key: { digest: createHash('sha256').update(content).digest('hex') } };
      const name = 'system.merges';
      const installation = JSON.stringify(['system-engine', name]);
      const existing = await owner.transaction(SQL_TRANSACTION_KINDS.snapshot, tx => readKindAssertions(tx, 'vertex', 'plugin', ['installation','scope'], {
        ...installationReadSelection, contract, subjectValues: [{ field: 'installation', values: [installation] }],
      }));
      const sources = existing.filter(record => record.values.installation === installation && record.values.scope === scope);
      if (sources.length > 1) throw new Error(`${WHERE}: more than one retained system.merges installation in the product`);
      const uid = sources[0]?.uid ?? await owner.transaction('write', async tx => (await startupBinding(tx, contract, name)).binding.sourceUid);
      const principal = await registerGraphPrincipal(owner, { producer: name, version: '1', kind: 'plugin', uid, sourceUid: uid, principalUid: uid, scope });
      const producer = bindGraphProducer(owner, contract, { principal, vertices: { [kind]: [] }, edges: {}, actions: ['assert', MERGE_ACTION] });
      let count = 0;
      const published = await publishValidatedManifests(owner, catalogue, undefined, undefined, async tx => {
        // Bring the mapping evidence into the same transaction. Its immutable identity makes retries repeatable.
        const existing = await readKindAssertions(tx,'vertex',target.kind,[],{contract,subjectKeys:[target.key]});
        if (existing.length === 0) {
          const { contract: active } = await startupBinding(tx, contract, producer.producer);
          await publishGraphDrafts(tx, active, { vertices: [{ ...target, values: { content }, producer: producer.producer, producerVersion: '1' }], removals: [] });
        }
        count = await bindIdentityAliases(tx, contract, producer, rows, 'Verified glossary key transition', [{ target }]);
      });
      return { rows: rows.length, bindings: count, published };
    });
  });
}

function table(content: string): Parameters<typeof applyOfflineKeyTransition>[4] {
  const [header, ...lines] = content.trimEnd().split('\n');
  const columns = header?.split('\t') ?? [];
  if (lines.length === 0 || COLUMNS.some(column => !columns.includes(column))) {
    throw new Error(`${WHERE}: the verified TSV must have entries and columns ${COLUMNS.join(', ')}`);
  }
  return lines.map((line, index) => {
    const cells = line.split('\t');
    const get = (column: typeof COLUMNS[number]) => cells[columns.indexOf(column)];
    try {
      const id = get('id'), uid = get('uid'), scope = get('identityScope');
      const proposedUid = get('proposedUid'), identifier = get('proposedIdentifier'), encoded = get('legacyKey');
      if (cells.length !== columns.length || get('contextId') !== '1' || !id || !uid || !scope || !proposedUid || !identifier || !encoded) {
        throw new Error('incomplete row or a non-root context');
      }
      // Read the jq @tsv escaping before parsing the stored JSON key.
      const key = JSON.parse(JSON.parse('"' + encoded.replaceAll('"', '\\"') + '"'));
      return {
        alias: { kind: KIND, uid: proposedUid, key: { identifier } },
        target: { id, uid, key, scope },
      };
    } catch (error) {
      throw new Error(`${import.meta.path}:${index + 2}: invalid transition row: ${String(error)}`, { cause: error });
    }
  });
}

await withSpan('maintenance.applyKeyTransition', {}, async () => {
  const [socket, product, mapping, ...extra] = Bun.argv.slice(2);
  if (!socket || !isAbsolute(socket) || !product || !mapping || extra.length > 0) {
    throw new Error(`${WHERE}: usage: bun scripts/apply-key-transition.ts <private-socket-directory> <offline-product-folder> <verified-tsv>`);
  }
  const content = await Bun.file(mapping).text();
  console.log(JSON.stringify(await applyOfflineKeyTransition(socket, product, KIND, content, table(content))));
});
