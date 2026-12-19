/**
 * Synthetic S5 GraphContract for baseline measurements on main (`d5ee731e7`).
 * Kept strictly outside src/ so no product adapter code is modified.
 */
import { generatedTableName, type GraphContract } from '../../src/graph/contract.js';
import { deterministicUid } from './generator.js';

export const S5_NODE_KIND = 's5.node';
export const S5_EDGE_KIND = 's5.link';

export const S5_CONTRACT: GraphContract = {
  vertex: [
    {
      name: S5_NODE_KIND,
      table: generatedTableName(S5_NODE_KIND, 'vertex'),
      key: ['name'],
      fields: [
        { name: 'name', type: 'text', lookup: true },
        { name: 'title', type: 'text', mentions: false },
      ],
      capability: 's5-bench',
    },
  ],
  edge: [
    {
      name: S5_EDGE_KIND,
      table: generatedTableName(S5_EDGE_KIND, 'edge'),
      from: [S5_NODE_KIND],
      to: [S5_NODE_KIND],
      fields: [],
      repeats: false,
      cardinality: { from: 'many', to: 'many' },
      labels: {
        en: { out: 'links to', in: 'linked from' },
        ru: { out: 'связан с', in: 'связь от' },
      },
      capability: 's5-bench',
    },
  ],
  dictionary: [],
};

export interface S5SystemIdentities {
  readonly productUid: string;
  readonly sourceAUid: string;
  readonly sourceBUid: string;
  readonly authorAUid: string;
  readonly authorBUid: string;
  readonly writerSourceUid: string;
  readonly writerAuthorUid: string;
  readonly loadOperationUid: string;
  readonly writeOperationUid: string;
}

export function buildS5Identities(seed: number): S5SystemIdentities {
  return {
    productUid: deterministicUid('s5.product', String(seed), 's5-bench'),
    sourceAUid: deterministicUid('s5.source', String(seed), 'author-a'),
    sourceBUid: deterministicUid('s5.source', String(seed), 'author-b'),
    authorAUid: deterministicUid('s5.author', String(seed), 'author-a'),
    authorBUid: deterministicUid('s5.author', String(seed), 'author-b'),
    writerSourceUid: deterministicUid('s5.source', String(seed), 'writer'),
    writerAuthorUid: deterministicUid('s5.author', String(seed), 'writer'),
    loadOperationUid: deterministicUid('s5.operation', String(seed), 'initial-load'),
    writeOperationUid: deterministicUid('s5.operation', String(seed), 'batch-write'),
  };
}
