/** Apply reviewed graph addresses and publish their catalogue to a closed store. */
import { createHash } from 'node:crypto';
import { createPostgresDatabaseOwner } from './database-owner.js';
import { prepareKeyTransitionStore } from './store-preparation-owner.js';
import { bindIdentityAliases } from '../graph/merges.js';
import { publishValidatedManifests, startupBinding, validateProductManifests } from '../graph/manifest-publication.js';
import { MERGE_ACTION, bindGraphProducer, registerGraphPrincipal } from '../graph/producer-binding.js';
import { publicationContractOf } from '../graph/publication-contract.js';
import { installationReadSelection, readKindAssertions } from '../graph/records.js';
import { publishGraphDrafts } from '../graph/write.js';
import { withSpan } from '../obs/trace.js';
import { SQL_TRANSACTION_KINDS } from '../sql-driver.js';

const WHERE = `${import.meta.path}:1`;
export async function applyOfflineKeyTransition(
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
    const owner = await createPostgresDatabaseOwner({ host: socket, user: 'postgres', database: 'madarch' });
    try {
      await prepareKeyTransitionStore(owner, contract);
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
    } finally {
      await owner.close();
    }
  });
}
