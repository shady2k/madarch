import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { stringify } from 'yaml';
import { createDraft } from '../src/product/draft.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { GraphContract } from '../src/graph/contract.js';
import { advanceRun, createRun } from '../src/graph/fill-state.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { prepareTestProduct } from './prepared-server.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';

export const authoredEnv = gitEnv(SAMPLE_IDENTITY);
/** A prepared product with both person-authored and agent-derived kinds. */
export async function authoredFixture(home: string, name = 'authored'): Promise<string> {
  const draft = createDraft({ home, name, gitEnv: authoredEnv });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  rmSync(join(draft.folder, 'madarch', 'kinds'), { recursive: true, force: true });
  // The authored-only product has no code kinds for the starter's file record page.
  rmSync(join(draft.folder, 'templates', 'code-file.yaml'));
  writeFolderManifest(draft.folder, stringify({
    edges: [{ name: 'entry-notebook', from: ['entry'], to: ['notebook'],
      labels: { en: { out: 'Notebook', in: 'Entries' }, ru: { out: 'Тетрадь', in: 'Записи' } },
      cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } }, 'on-parent-delete': 'restrict' },
      { name: 'use-case-step-use-case', from: ['use-case-step'], to: ['doc.use-case'],
        labels: { en: { out: 'Use case', in: 'Steps' }, ru: { out: 'Сценарий', in: 'Шаги' } },
        cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } }, 'on-parent-delete': 'restrict' }],

    kinds: {
      notebook: { source: 'graph', origin: 'person', key: ['name'], fields: [{ name: 'name', type: 'text', producers: ['person'] }] },
      entry: { source: 'graph', origin: 'person', key: ['order'],
        'key-edges': [{ role: 'notebook', edge: 'entry-notebook', side: 'from' }],
        fields: [{ name: 'order', type: 'integer', producers: ['person'] }, { name: 'action', type: 'text', producers: ['person'] }] },
      'doc.use-case': { source: 'graph', origin: 'person', key: ['identifier'], fields: [
        { name: 'identifier', type: 'text', producers: ['person'] }, { name: 'name', type: 'text', producers: ['person'] },
      ] },
      'use-case-step': { source: 'graph', key: ['order'], 'key-edges': [
        { role: 'use-case-step-use-case', edge: 'use-case-step-use-case', side: 'from' },
      ], fields: [
        { name: 'order', type: 'integer', binding: { agent: 'Number the steps in order.' } },
        { name: 'action', type: 'text', binding: { agent: 'Describe the action.' } },
      ] },
      note: { source: 'graph', origin: 'person', title: 'title', fields: [
      { name: 'title', type: 'text', producers: ['person'] },
      { name: 'count', type: 'integer', nullable: true, producers: ['person'] },
    ] } },
  }));
  execFileSync('git', ['add', '-A'], { cwd: draft.folder, env: authoredEnv });
  execFileSync('git', ['commit', '-qm', 'Declare fixture authored kind'], { cwd: draft.folder, env: authoredEnv });
  const closePreparation = await prepareTestProduct(draft.folder, home);
  await closePreparation();
  return draft.folder;
}

/** Retain the completed-run precondition without starting any fill workers. */
export async function recordAuthoredFixtureFill(owner: DatabaseOwner, contract: GraphContract): Promise<void> {
  const fill = { transaction: owner.transaction.bind(owner), graphContract: withAssertionContract(contract) };
  const runId = 'authored-fixture';
  const at = 1_700_000_000_000;
  await createRun(fill, { runId, product: 'authored', at });
  for (const event of [
    { type: 'plan', configuration: 'fixture', at: at + 1 },
    { type: 'start', stages: 1, at: at + 2 },
    { type: 'complete', evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true }, at: at + 3 },
  ] as const) {
    const answer = await advanceRun(fill, { runId, event });
    if (!answer.ok) throw new Error(`Could not record the authored fixture’s ${event.type} transition.`);
  }
}
