import { applicabilitySnapshotOf } from '../src/graph/applicability.js';
import { prepareTestStore } from './test-database.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { validateProductManifests, publishValidatedManifests, readPublishedManifest } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { runFill, type RunFillOptions } from '../src/fill/run.js';
import { createStagesFill, type StagesFillOptions } from '../src/product/fill-stages.js';
import { startKnowledgeFill, type KnowledgeFillOptions } from '../src/knowledge/fill-run.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';

function declarationsOf(folder: string) {
  const validated = validateProductManifests(folder);
  if (!validated.ok) throw new Error(validated.findings.map(finding => `${finding.file}:${finding.line}: ${finding.message}`).join('\n'));
  return validated.value;
}

/** Contract used when preparing a product fixture's store. */
export function fixtureGraphContract(folder: string) {
  const validated = declarationsOf(folder);
  return withManifestContract(validated === undefined ? EMPTY_CONTRACT : graphContractOf(validated.manifest));
}

/** A test that edits its fixture must publish it before asking the fill to execute those rules. */
export async function publishFixtureCatalogue(owner: DatabaseOwner, folder: string): Promise<void> {
  const validated = declarationsOf(folder);
  if (validated === undefined) return;
  const contract = withManifestContract(graphContractOf(validated.manifest));
  await prepareTestStore(owner, { contract });
  await publishValidatedManifests(owner, validated, contract);
}

export async function runPublishedFixtureFill(options: RunFillOptions) {
  await publishFixtureCatalogue(options.database, options.product);
  return await runFill(options);
}

export async function publishedFixtureStages(options: StagesFillOptions) {
  await publishFixtureCatalogue(options.database, options.product);
  return await createStagesFill(options);
}

export async function startPublishedFixtureFill(options: KnowledgeFillOptions) {
  await publishFixtureCatalogue(options.database, options.productFolder);
  return await startKnowledgeFill(options);
}

export async function publishedFixtureApplicability(owner: DatabaseOwner) {
  const manifest = await owner.transaction('snapshot', tx => readPublishedManifest(tx));
  if (manifest === undefined) throw new Error(owner.location + ':1: the fixture has no published manifest');
  return applicabilitySnapshotOf(manifest);
}
