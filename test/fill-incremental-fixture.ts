import { EMPTY_CONTRACT, type EdgeDraft, type GraphContract, type VertexDraft } from '../src/graph/contract.js';
import { queryDigest, readMembership, writeOrchestration } from '../src/graph/fill-orchestration.js';
import {
  fillEdge,
  readRunGraphUidIn,
  trackedReadDependencyKey,
  withFillStateIn,
} from '../src/graph/fill-state.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import type { TestDatabaseOwner } from './test-database.js';

export const NOW = 1_760_000_000_000;

export const TEST_CONTRACT: GraphContract = withAssertionContract(withManifestContract({
  ...EMPTY_CONTRACT,
  vertex: [
    {
      name: 'code.file',
      table: 'v_code_file',
      capability: 'code',
      key: ['path'],
      fields: [
        { name: 'path', type: 'text', lookup: true },
        { name: 'blob', type: 'text' },
      ],
    },
    {
      name: 'code.summary',
      table: 'v_code_summary',
      capability: 'code',
      key: ['path'],
      fields: [
        { name: 'path', type: 'text', lookup: true },
        { name: 'note', type: 'text' },
      ],
    },
  ],
  edge: [],
}));

export async function writeFileFact(owner: TestDatabaseOwner, path: string, blob: string): Promise<void> {
  await writeOrchestration(owner, async tx => {
    await withFillStateIn(tx, TEST_CONTRACT, undefined, () =>
      publishGraphDrafts(tx, TEST_CONTRACT, {
        vertices: [{
          kind: 'code.file',
          key: { path },
          producer: 'test-producer',
          producerVersion: '1',
          values: { path, blob },
        }],
        edges: [],
        removals: [],
      }),
    );
  });
}

export async function retractFileFact(owner: TestDatabaseOwner, path: string): Promise<void> {
  await writeOrchestration(owner, async tx => {
    await withFillStateIn(tx, TEST_CONTRACT, undefined, () =>
      publishGraphDrafts(tx, TEST_CONTRACT, {
        vertices: [],
        edges: [],
        removals: [{
          kind: 'code.file',
          key: { path },
          producer: 'test-producer',
        }],
      }),
    );
  });
}

export async function seedConsumerUnitsBatch(
  owner: TestDatabaseOwner,
  items: readonly {
    readonly product: string;
    readonly runId: string;
    readonly stageId: string;
    readonly scopeKey: string;
    readonly query: string;
    readonly rows: readonly unknown[];
    readonly inputsDigest: string;
    readonly at: number;
  }[],
): Promise<void> {
  if (items.length === 0) return;
  await writeOrchestration(owner, async tx => {
    const runUid = (await readRunGraphUidIn(tx, items[0]!.runId))!;
    const vertices: VertexDraft[] = [];
    const edges: EdgeDraft[] = [];
    for (const [idx, item] of items.entries()) {
      const unitId = `${item.stageId}/${item.scopeKey}`;
      const unitUid = newUid();
      const readUid = newUid();
      const cvUid = newUid();
      vertices.push(
        {
          kind: 'system.unit',
          key: {},
          uid: unitUid,
          producer: 'fill-state',
          producerVersion: '1',
          values: {
            unit_name: unitId,
            product_name: item.product,
            stage_name: item.stageId,
            scope: item.scopeKey,
            generation: 1,
            state: 'published',
            inputs_digest: item.inputsDigest,
            fence: 1,
            attempt: 1,
            retries_left: 2,
            retry_at: null,
            replacement_generation: null,
            skipped_because: null,
            published_at: item.at,
            stale_at: null,
            updated_at: item.at,
            plan_stage_name: item.stageId,
            plan_stage_unit_name: item.scopeKey,
            plan_scope: item.scopeKey,
            plan_stage_position: 1,
            plan_position: idx,
            planned_at: item.at,
          },
        },
        {
          kind: 'system.unit-cache-version',
          key: {},
          uid: cvUid,
          producer: 'fill-state',
          producerVersion: '1',
          values: { name: 'stage', version: `${item.stageId}@1` },
        },
        {
          kind: 'system.tracked-read',
          key: {},
          uid: readUid,
          producer: 'fill-state',
          producerVersion: '1',
          values: {
            query_digest: queryDigest(item.query),
            query: item.query,
            membership: readMembership(item.rows),
            members: item.rows.length,
            seq: 1,
            at: item.at,
            dependency_key: trackedReadDependencyKey(item.query, item.rows.length),
          },
        },
      );
      edges.push(
        fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', runUid),
        fillEdge('system.unit-cache-version-unit', 'system.unit-cache-version', cvUid, 'system.unit', unitUid),
        fillEdge('system.tracked-read-unit', 'system.tracked-read', readUid, 'system.unit', unitUid),
      );
    }
    await withFillStateIn(tx, TEST_CONTRACT, undefined, () =>
      publishGraphDrafts(tx, TEST_CONTRACT, { vertices, edges, removals: [] }),
    );
  });
}
