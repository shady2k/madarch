#!/usr/bin/env bun
/** Offline maintenance for an isolated PostgreSQL product copy. The product CLI exposes no transition command. */
import { isAbsolute } from 'node:path';
import { applyOfflineKeyTransition } from '../src/adapters/key-transition.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { withSpan } from '../src/obs/trace.js';

const WHERE = `${import.meta.path}:1`;
const KIND = 'doc.term';
const COLUMNS = ['id', 'uid', 'contextId', 'identityScope', 'legacyKey', 'proposedIdentifier', 'proposedUid'] as const;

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
  const rows = table(content);
  const check = validateProductManifests(product);
  if (!check.ok) throw new Error(check.findings.map(finding => `${finding.file}:${finding.line}: ${finding.message}`).join('\n'));
  const catalogue = check.value;
  if (catalogue === undefined) throw new Error(`${WHERE}: ${product} has no prospective catalogue`);
  const applied = await applyOfflineKeyTransition(socket, catalogue.manifest, KIND, content, rows,
    (owner, bind) => publishValidatedManifests(owner, catalogue, undefined, undefined, bind));
  console.log(JSON.stringify(applied));
});
