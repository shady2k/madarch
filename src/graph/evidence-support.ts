/** A declared semantic role maps product vocabulary into evidence support proof. */
import type { SqlExecutor } from '../sql-driver.js';
import type { KindsManifest, SemanticBinding } from '../product/manifest/kinds.js';
import { withSpan } from '../obs/trace.js';
import { assertionValueTableName } from './contract.js';
import type { EvidenceSupportRoles } from './evidence-read.js';
import { decodeManifestValue } from './manifest-value.js';

export function evidenceSupportRoles(bindings: ReadonlyMap<string, SemanticBinding> | undefined): (EvidenceSupportRoles & { readonly kind: string }) | undefined {
  const binding = bindings?.get('evidence-support');
  const about = binding?.edges?.['about'];
  if (binding === undefined || about === undefined) return undefined;
  return { kind: binding.kind, edgeKind: about.kind, direction: about.direction };
}

/** Read published `evidence-support` semantic role directly from the store without importing publication writers. */
export async function readPublishedEvidenceSupport(
  executor: SqlExecutor,
  context: number,
): Promise<(EvidenceSupportRoles & { readonly kind: string }) | undefined> {
  return await withSpan('graph.evidenceSupport.readPublished', {}, async () => {
    const table = assertionValueTableName('manifest.catalogue', 'vertex', 'declaration');
    const { rows } = await executor.query<{ operation: 'assert' | 'retract'; value: string | null }>(
      `SELECT a.operation, v.value
       FROM node n
       JOIN entity k ON k.id=n.entity_id AND k.name='manifest.catalogue' AND k.sort='vertex'
       JOIN edge subject ON subject.to_node=n.id
       JOIN assertion_vertex_subject av ON av.subject_edge_id=subject.id
       JOIN assertion a ON a.assertion_id=av.assertion_id
       LEFT JOIN "${table}" v ON v.assertion_id=a.assertion_id
       WHERE n.key->>'name'='product' AND a.property='declaration' AND a.context_id IN ($1::bigint, 1)
         AND a.valid_from<=clock_timestamp() AND (a.valid_to IS NULL OR a.valid_to>clock_timestamp())
       ORDER BY (a.context_id=$1::bigint) DESC, a.recorded_sequence DESC
       LIMIT 1`,
      [context],
    );
    const held = rows[0];
    if (held?.operation !== 'assert' || typeof held.value !== 'string') return undefined;
    const manifest = decodeManifestValue(JSON.parse(held.value)) as KindsManifest;
    return evidenceSupportRoles(manifest.semanticBindings);
  });
}
