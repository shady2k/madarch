/**
 * The starter catalogue's new kinds are entities a reader reaches (madarch-64o5.109, .114 and .115): a product made
 * with the `everything` template publishes its catalogue, and the catalogue page lists the access kinds, the behaviour
 * kinds and the decision kinds the owner agreed. This is the acceptance walk the change record names.
 */
import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDraft } from '../src/product/draft.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { executeGraphql, type MessageBody } from '../src/graph/graphql-execute.js';
import { vanishedCurrentEvidence } from '../src/graph/records.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { sha256Hex } from '../src/graph/digest.js';
import { byCodePoint } from '../src/model/order.js';
import { createTestDatabaseOwner } from './test-database.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { setManifestPublicationState } from '../src/product/manifest-publication-state.js';

import { bindTestWriteCapability } from './write-capability-fixture.js';
import { traceFiles } from '../src/obs/trace.js';
import { TraceSpanReader } from '../src/obs/trace-report.js';

test('a starter product publishes its catalogue and distinguishes starter evidence from stale source evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-catalogue-kinds-'));
  let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home: root, name: 'catalogue-kinds', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const folder = draft.folder;
    const validation = validateProductManifests(folder);
    if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
    if (validation.value === undefined) throw new Error(`${folder}:1: no manifest`);
    const manifest = validation.value.manifest;
    const contract = graphContractOf(manifest);
    const installed = withManifestContract(contract);
    owner = await createTestDatabaseOwner({ graphContract: installed });
    await publishValidatedManifests(owner, validation.value);
    const fresh = await vanishedCurrentEvidence(owner, contract, { limit: 1000 });
    expect(fresh.rows).toHaveLength(0);
    expect(fresh.next).toBeUndefined();
    // The page also lists the protected engine kinds the catalogue's declarations name (decision 0039, item 9):
    // `system.product`, the root every kind derives from after R1 (the owner's decision of 2026-11-19, 0b5028570), and
    // `system.problem`, the end of `task-problem`. Both are one vertex each, not duplicates of catalogue kinds.
    // The names themselves, not a count (ALX-531): a catalogue that lost `system.problem` and showed another protected
    // kind instead would keep the count, and the per-kind checks below reach none of the two.
    const declared = new Set([...manifest.kinds.keys(), ...manifest.catalog!.kinds.keys()]);
    const expectedNames = [...declared, 'system.product', 'system.problem'].sort(byCodePoint);
    const listedNames: string[] = [];
    let after: string | null = null;
    for (;;) {
      const page = await executeGraphql(owner, { manifest, folder }, {
        query: 'query ($after: String) { allCatalogueEntity(first: 200, after: $after) { pageInfo { hasNextPage endCursor } edges { node { name } } } }',
        variables: { after },
      });
      const body = page.body as MessageBody;
      if (body.errors !== undefined) throw new Error(`${folder}:1: GraphQL HTTP ${String(page.status)}: ${JSON.stringify(body.errors)}`);
      const held = (body.data as { allCatalogueEntity: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; edges: { node: { name: string } }[] } }).allCatalogueEntity;
      for (const edge of held.edges) listedNames.push(edge.node.name);
      if (!held.pageInfo.hasNextPage) break;
      after = held.pageInfo.endCursor;
    }
    expect([...listedNames].sort(byCodePoint)).toEqual(expectedNames);
    // The catalogue's own index (ALX-3059): every declared kind once, the engine's service vertices left out, and the
    // split between the kinds the product holds and the kinds available to connect. The sets are read by key, not only
    // counted, so a kind that replaced another would not pass.
    const index = await executeGraphql(owner, { manifest, folder }, {
      query: '{ catalogueIndex(lang: "ru") { groups { name parent labels } kinds { key one many definition group count inProduct templatePolicy entryId } } }',
    });
    const indexBody = index.body as MessageBody;
    if (indexBody.errors !== undefined) throw new Error(`${folder}:1: GraphQL HTTP ${String(index.status)}: ${JSON.stringify(indexBody.errors)}`);
    type IndexKind = { key: string; one: string; many: string; definition: string | null; group: string | null; count: number; inProduct: boolean; templatePolicy: string; entryId: string | null };
    const catalogue = (indexBody.data as { catalogueIndex: { groups: { name: string; parent: string | null; labels: Record<string, string> }[]; kinds: IndexKind[] } }).catalogueIndex;
    expect(catalogue.kinds.map((one) => one.key)).toEqual([...declared].sort(byCodePoint));
    const byKey = new Map(catalogue.kinds.map((one) => [one.key, one]));
    for (const service of ['system.product', 'system.problem']) expect([service, byKey.has(service)]).toEqual([service, false]);
    // A connected kind is in the product before its first record, and its page is reachable.
    const connected = byKey.get('person');
    expect(connected).toMatchObject({ key: 'person', inProduct: true, templatePolicy: 'page', count: 0, entryId: expect.any(String) });
    // Its words are the product's, in the reader's language, not the kind's name.
    expect(connected?.one).toBe(manifest.catalog?.kinds.get('person')?.labels['ru']?.['one'] as string);
    expect(connected?.many).toBe(manifest.catalog?.kinds.get('person')?.labels['ru']?.['many'] as string);
    // A `none` kind without a graph contract is listed, available to connect, and opens no page.
    expect(manifest.kinds.has('deployment-environment')).toBe(false);
    expect(byKey.get('deployment-environment')).toMatchObject({ key: 'deployment-environment', inProduct: false, templatePolicy: 'none', entryId: null });
    expect(byKey.get('deployment-environment')?.definition).not.toBeNull();
    // A `none` kind the product takes with a graph contract holds records but still opens no page: `taken` alone would
    // have called it «в продукте» (ALX-3059).
    expect(manifest.kinds.has('screen')).toBe(true);
    expect(byKey.get('screen')).toMatchObject({ key: 'screen', inProduct: false, templatePolicy: 'none', entryId: null });
    // The numbers come from the declarations: 122 kinds in the product and 385 available to connect.
    expect(catalogue.kinds.filter((one) => one.inProduct)).toHaveLength(122);
    expect(catalogue.kinds.filter((one) => one.templatePolicy === 'none')).toHaveLength(385);
    // The groups are the same snapshot's, with their labels and parents.
    expect(catalogue.groups.map((one) => one.name)).toEqual([...manifest.groups.keys()]);
    for (const group of manifest.groups.values()) {
      expect(catalogue.groups.find((one) => one.name === group.name)).toMatchObject({ parent: group.parent ?? null, labels: group.labels });
    }
    // A `none` kind's entry stays reachable as a catalogue entity even though its page is not.
    const noneEntry = await executeGraphql(owner, { manifest, folder }, { query: '{ catalogueEntity(name: "deployment-environment") { name taken } }' });
    expect((noneEntry.body as MessageBody).data).toMatchObject({ catalogueEntity: { name: 'deployment-environment', taken: false } });
    // Every kind the owner agreed is a catalogue entity a reader reaches, with its name in both languages.
    for (const kind of ['person', 'role', 'permission', 'iam-role', 'activity', 'activity-node', 'class-diagram', 'logical-data-model', 'use-case-step', 'scenario-step', 'process-event', 'state-machine', 'state-event', 'proposed-kind', 'doc.decision', 'business-process', 'runtime-scenario', 'work-span', 'container-health-check']) {
      const page = await executeGraphql(owner, { manifest, folder }, { query: `{ catalogueEntity(name: "${kind}", lang: "ru") { name label } }` });
      const body = page.body as MessageBody;
      if (body.errors !== undefined) throw new Error(`${folder}: GraphQL HTTP ${String(page.status)}: ${JSON.stringify(body.errors)}`);
      expect([kind, (body.data as { catalogueEntity: { name: string } | null }).catalogueEntity?.name]).toEqual([kind, kind]);
    }
    const role = await executeGraphql(owner, { manifest, folder }, { query: '{ catalogueEntity(name: "role", lang: "ru") { label definition } }' });
    expect((role.body as MessageBody).data).toMatchObject({ catalogueEntity: { label: 'Роль' } });
    const person = await executeGraphql(owner, { manifest, folder }, { query: '{ catalogueEntity(name: "person", lang: "ru") { label } }' });
    expect((person.body as MessageBody).data).toMatchObject({ catalogueEntity: { label: 'Человек' } });
    const permission = await executeGraphql(owner, { manifest, folder }, { query: '{ catalogueEntity(name: "permission", lang: "ru") { label } }' });
    expect((permission.body as MessageBody).data).toMatchObject({ catalogueEntity: { label: 'Право' } });

    // The page of a kind extends the base entity page (decision 0036, section 6), so it asks `details` and `trail` of
    // the entry: the entry states the fields its declaration names, holding no value of its own, and sits in no
    // container. A null answer to either is a non-null field the whole page operation fails on.
    const page = await executeGraphql(owner, { manifest, folder }, { query: '{ catalogueEntity(name: "task") { details { name type key value contested assertions { id } } trail { id } } }' });
    const pageBody = page.body as MessageBody;
    if (pageBody.errors !== undefined) throw new Error(`${folder}: GraphQL HTTP ${String(page.status)}: ${JSON.stringify(pageBody.errors)}`);
    const entry = (pageBody.data as { catalogueEntity: { details: Record<string, unknown>[]; trail: unknown[] } }).catalogueEntity;
    const taskKind = manifest.kinds.get('task');
    if (taskKind === undefined) throw new Error(`${folder}:1: the starter catalogue declares no kind "task"`);
    expect(entry.details.map((one) => one['name'])).toEqual((taskKind.fields ?? []).map((field) => field.name).sort(byCodePoint));
    expect(entry.details.every((one) => one['value'] === null && one['contested'] === false && (one['assertions'] as unknown[]).length === 0)).toBe(true);
    expect(entry.details.filter((one) => one['key'] === true).map((one) => one['name'])).toEqual([...(taskKind.key ?? [])].sort(byCodePoint));
    expect(entry.trail).toEqual([]);

    const repository = { kind: 'code.repository', key: { name: 'example' } };
    const file = { kind: 'code.file', key: { path: 'example.txt' }, keyEdges: { 'code.file-repository': repository } };
    const blob = (content: string) => ({ kind: 'code.blob', key: { digest: sha256Hex(Buffer.from(content)) }, values: { content } });
    const original = blob('original bytes');
    const replacement = blob('updated bytes');
    const unsupported = blob('bytes without a source file');
    const producer = { producer: 'fixture', producerVersion: '1' };
    const support = { kind: 'code.blob-about', from: original, to: file, ...producer };
    const idea = (identifier: string, target: ReturnType<typeof blob>) => ({
      kind: 'idea', key: { identifier }, values: { title: identifier, status: 'proposed' }, evidence: [{ target }],
    });
    const evidenceContract = {
      ...contract,
      vertex: contract.vertex.filter(({ name }) => name === 'idea' || name === 'code.blob'),
      edge: contract.edge.filter(({ name }) => name === support.kind),
    };
    await owner.transaction('write', async (tx) => {
      await publishGraphDrafts(tx, installed, {
        vertices: [repository, file, original, unsupported, idea('original', original), idea('unsupported', unsupported)]
          .map((vertex) => ({ ...vertex, ...producer })),
        edges: [support], removals: [],
      });
    });
    const current = await vanishedCurrentEvidence(owner, evidenceContract);
    expect(current.rows.length).toBeGreaterThan(0);
    expect(current.rows.every((row) => row.key['identifier'] === 'unsupported' && row.applicability === 'unavailable'
      && row.state.currentApplicability === 'unknown' && row.state.availability === 'available')).toBe(true);

    await owner.transaction('write', async (tx) => {
      await publishGraphDrafts(tx, installed, {
        vertices: [{ ...replacement, ...producer }],
        edges: [{ ...support, from: replacement }], edgeRemovals: [support], removals: [],
      });
    });
    const changed = await vanishedCurrentEvidence(owner, evidenceContract);
    const stale = changed.rows.filter((row) => row.key['identifier'] === 'original');
    expect(stale.length).toBeGreaterThan(0);
    expect(stale.every((row) => row.evidence.target.kind === 'code.blob' && row.applicability === 'stale'
      && row.state.historicalValidity === 'valid' && row.state.availability === 'available')).toBe(true);
  } finally {
    if (owner !== undefined) await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('the Problems API reads a cold listing and count on the populated starter catalogue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-problems-api-'));
  // The case follows one batch to the assertion read it made and to that read's own string dimensions: the two families
  // fold into their boundary in the usual mode (ALX-2211), so the record it reads is the detailed one.
  const previousDetail = process.env['MADARCH_TRACE_DETAIL'];
  process.env['MADARCH_TRACE_DETAIL'] = '1';
  try {
    const draft = createDraft({ home: root, name: 'problem-fixture', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const folder = draft.folder;
    const validation = validateProductManifests(folder);
    if (!validation.ok || validation.value === undefined) throw new Error(JSON.stringify(validation));
    const knowledgeRoot = knowledgeRootOf(root);
    const contract = withManifestContract(graphContractOf(validation.value.manifest));
    const catalogue = validation.value.vertices.find(draft => draft.kind === 'manifest.catalogue' && draft.key['name'] === 'product');
    if (catalogue === undefined) throw new Error(`${folder}:1: fixture has no catalogue draft`);
    const owner = await createTestDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, knowledgeRoot)), graphContract: contract });
    try {
      const blob = { kind: 'code.blob', key: { digest: sha256Hex(Buffer.from('unsupported bytes')) }, values: { content: 'unsupported bytes' } };
      const producer = { producer: 'fixture', producerVersion: '1' };
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, contract);
        await publishGraphDrafts(tx, contract, { vertices: [
          { ...catalogue, evidence: [] }, { ...blob, ...producer },
          { kind: 'idea', key: { identifier: 'sample' }, values: { title: 'Sample', status: 'proposed' }, evidence: [{ target: blob }], ...producer },
        ], edges: [], removals: [] });
      });
      setManifestPublicationState(folder, { status: 'published' });
      const errors: string[] = [];
      const readings: { path: string; milliseconds: number; open: number }[] = [];
      for (const path of ['/api/problems', '/api/problems?count=1']) {
        const server = await startServer({ productFolder: folder, knowledgeRoot, appFolder: root, port: 0, fillProcess: false,
          log: () => {}, errorLog: line => errors.push(line) });
        try {
          // Open the store without collecting a Problems listing on this server.
          const schema = await browserFetch(`${server.url}/graphql/schema`);
          expect(schema.status, JSON.stringify(errors)).toBe(200);
          await schema.text();
          const started = performance.now();
          const response = await browserFetch(`${server.url}${path}`);
          const body = await response.json() as { open: number; categories?: { rule: string }[]; problems?: { rule: string }[] };
          readings.push({ path, milliseconds: Math.round(performance.now() - started), open: body.open });
          expect(response.status, JSON.stringify({ body, errors })).toBe(200);
          expect(body.problems).toBeUndefined();
          if (path === '/api/problems') expect(body.categories?.some(row => row.rule === 'evidence-applicability')).toBe(true);
        } finally { await server.stop(); }
        const spans = new TraceSpanReader().read(traceFiles(knowledgeRoot)[0]!.file);
        const evidence = spans.filter(span => span.name === 'graph.vanishedCurrentEvidence');
        expect(evidence).toHaveLength(1);
        const transaction = spans.find(span => span.parentSpanId === evidence[0]!.spanId && span.name === 'db.transaction');
        expect(transaction).toBeDefined();
        const inside = new Set<string>([transaction!.spanId]);
        for (let added = true; added;) {
          added = false;
          for (const span of spans) {
            if (span.parentSpanId !== undefined && span.spanId !== undefined && inside.has(span.parentSpanId) && !inside.has(span.spanId)) {
              inside.add(span.spanId);
              added = true;
            }
          }
        }
        const reads = spans.filter(span => span.spanId !== undefined && span.spanId !== transaction!.spanId && inside.has(span.spanId));
        expect(reads.filter(span => span.name === 'graph.currentEvidence.links').map(span => span.attributes['graph.evidence.links'])).toEqual([4]);
        const batches = new Set(reads.filter(span => span.name === 'graph.records.batch').map(span => span.spanId));
        expect(spans.filter(span => span.parentSpanId !== undefined && batches.has(span.parentSpanId) && span.name === 'graph.assertions.read')
          .map(span => [span.attributes['graph.kinds'], span.attributes['graph.subject.counts']])).toEqual([['["idea"]', '[1]']]);
        // A cold server reads the published manifest once for the manifest memo and once while opening the reader's pins.
        expect(spans.filter(span => span.traceId === evidence[0]!.traceId && span.name === 'manifest.readPublished')).toHaveLength(2);
      }
      expect(readings[0]!.open).toBeGreaterThan(0);
      expect(readings[1]!.open).toBe(readings[0]!.open);
      console.info(JSON.stringify(readings));
    } finally { await owner.close(); }
  } finally {
    if (previousDetail === undefined) delete process.env['MADARCH_TRACE_DETAIL'];
    else process.env['MADARCH_TRACE_DETAIL'] = previousDetail;
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
