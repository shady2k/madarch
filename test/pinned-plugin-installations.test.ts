import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitProduct } from './knowledge-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { readPublishedManifestWithRevision, publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { createStagesFill } from '../src/product/fill-stages.js';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';

test('preparation uses the published lock after the checkout and HEAD change', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-published-installs-'));
  const owner = await createTestDatabaseOwner({ graphContract: withManifestContract(EMPTY_CONTRACT) });
  try {
    execFileSync('git', ['init', '-q', folder]);
    mkdirSync(join(folder, 'madarch'));
    writeFolderManifest(folder, 'kinds:\n  term: { source: document, terms: ["docs/*.md"] }\n');
    const lock = (version: string) => [
      'plugins:', '  - id: idle', '    version: ' + version,
      '    path: plugins/idle', '    closure: ' + 'a'.repeat(64), '',
    ].join('\n');
    writeFileSync(join(folder, 'madarch/plugins.lock'), lock('1.0.0'));
    commitProduct(folder, 'Approve an idle installed plugin');
    const validated = validateProductManifests(folder);
    if (!validated.ok || validated.value === undefined) throw new Error(JSON.stringify(validated));
    await publishValidatedManifests(owner, validated.value);
    const before = await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx));
    writeFileSync(join(folder, 'madarch/plugins.lock'), lock('9.0.0'));
    commitProduct(folder, 'Change the lock without publishing');
    rmSync(join(folder, 'madarch/plugins.lock'));
    let installed: string[] | undefined;
    await createStagesFill({
      product: folder,
      database: owner,
      prepareContract: async (contract, plugins) => {
        await prepareTestStore(owner, { contract });
        installed = plugins.map(({ id, version }) => id + '@' + version);
      },
    });
    expect(installed).toEqual(['idle@1.0.0']);
    const after = await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx));
    expect(after?.revision).toBe(before?.revision);
  } finally {
    await owner.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
