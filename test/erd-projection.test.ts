/** A non-SQL product publishes a paged Archify ERD section. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseOwner, OuterTransaction } from '../src/adapters/database-owner.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { startupBinding, validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { readKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { executeGraphql, readErdProjection, type MessageBody } from '../src/graph/graphql-execute.js';
import { erdOf } from '../src/render/erd.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { pinContext } from '../src/graph/context.js';
import { activateGraphProducer, bindGraphProducer } from '../src/graph/producer-binding.js';
import { registerSystemSource } from '../src/graph/system-installation.js';
import { resolveDuplicate } from '../src/graph/merges.js';

/** The fixture's own manifest: two kinds and the two relations between them, named by the product and by nothing else. */
const MANIFEST = `
language: en
purposes:
  structure:
    labels:
      en: Structure
      ru: Структура
    order: 10
groups:
  fixture:
    en: Fixture
    ru: Пример
    short:
      en: Fixture
      ru: Пример
    open: true
  fixture.fixture:
    en: Fixture
    ru: Пример
    short:
      en: Fixture
      ru: Пример
    parent: fixture
catalog:
  subgroup-kind-bound: 12
  attributes:
  - version
  origin-marks:
  - document
  - agent-from-graph
  extractor-mark: extractor
  template-policies:
  - page
  - member
  - none
  relations:
    contains: null
edges:
- name: fixture.member
  from: [fixture.box]
  to: [fixture.box]
  labels:
    en: {out: belongs to, in: contains}
    ru: {out: входит в, in: содержит}
  cardinality:
    from: {min: 0, max: 1}
    to: {min: 0, max: null}
- name: fixture.holds
  from:
  - fixture.box
  to:
  - fixture.row
  labels:
    en:
      out: holds
      in: held by
    ru:
      out: содержит
      in: содержится в
  cardinality:
    from:
      min: 0
      max: null
    to:
      min: 0
      max: 1
- name: fixture.wires
  from: [fixture.row]
  to: [fixture.row]
  repeats: true
  discriminator: role
  labels:
    en: {out: connects, in: connected from}
    ru: {out: соединяет, in: соединён с}
  cardinality:
    from: {min: 0, max: null}
    to: {min: 0, max: null}
- name: fixture.links
  from:
  - fixture.box
  to:
  - fixture.box
  repeats: true
  discriminator: role
  labels:
    en:
      out: links to
      in: linked from
    ru:
      out: связан с
      in: связан с
  fields:
  - name: role
    type: text
    nullable: true
    producers:
    - agent
  cardinality:
    from:
      min: 0
      max: null
    to:
      min: 0
      max: null
kinds:
  fixture.box:
    group: fixture.fixture
    id: fixture.box
    purpose: structure
    definition: A box of the neutral fixture.
    description:
      en: A box of the neutral fixture, holding the rows the demo puts inside it.
      ru: Блок нейтрального примера, в котором лежат строки демонстрации.
    sources:
    - https://example.test/standard
    acquisition:
    - document
    relation-constraints:
      out: []
      in: []
    template-policy: page
    source: graph
    title: name
    labels:
      en:
        one: Box
        many: Boxes
      ru:
        one: Блок
        many: Блоки
    fields:
    - name: name
      type: text
      producers:
      - agent
    key:
    - name
  fixture.row:
    group: fixture.fixture
    id: fixture.row
    purpose: structure
    definition: A row inside a box of the neutral fixture.
    description:
      en: A row inside a box of the neutral fixture, named by its code and marked with what it is.
      ru: Строка внутри блока нейтрального примера, названная кодом и помеченная тем, что она есть.
    sources:
    - https://example.test/standard
    acquisition:
    - document
    relation-constraints:
      out: []
      in: []
    template-policy: none
    source: graph
    title: code
    labels:
      en:
        one: Row
        many: Rows
      ru:
        one: Строка
        many: Строки
    fields:
    - name: code
      type: text
      producers:
      - agent
    - name: marks
      type: json
      nullable: true
      producers:
      - agent
      schema:
        $schema: https://json-schema.org/draft/2020-12/schema
        type: array
        items:
          type: string
    key:
    - code
`;

const neutral = (first: number): string => `template: neutral
extends: entity
records: [fixture.box]
sections:
- id: picture
  component: diagram
  'on': root
  query: |
    relationProjection(id: $id, mode: NEIGHBORS, fieldOwner: {edge: "fixture.holds", direction: IN},
      link: "fixture.wires", first: $picture_first, after: $picture_after, lang: $lang) {
      edges { node { rowType entity { id kind label } ownerId edgeId discriminator fromId toId } }
      pageInfo { endCursor hasNextPage }
    }
  params:
    renderer: archify
    variant: erd
    pageSize: ${first}
    linkListTitle: { en: Links, ru: Связи }
`;

const IDENTITY = { producer: 'fixture', producerVersion: '1' };

/** An owner whose statements are counted, so a batch is told apart from a question per row. */
function counting(owner: DatabaseOwner): { owner: DatabaseOwner; statements: () => number; windows: () => number } {
  let count = 0;
  let windows = 0;
  const wrap = (transaction: OuterTransaction): OuterTransaction => ({
    ...transaction,
    query: <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => { count += 1; if (sql.includes('anchor AS MATERIALIZED')) windows += 1; return transaction.query<Row>(sql, values); },
  });
  return {
    owner: {
      ...owner,
      transaction: (kind, work) => owner.transaction(kind, (transaction) => work(wrap(transaction))),
      run: (work) => owner.run((transaction) => work(wrap(transaction))),
    },
    statements: () => count,
    windows: () => windows,
  };
}

let root = '';
let folder = '';
let owner: DatabaseOwner;
let counter: { owner: DatabaseOwner; statements: () => number; windows: () => number };
let manifest: KindsManifest;
let contract: ReturnType<typeof withManifestContract>;
let boxA = '';

const box = (name: string) => ({ kind: 'fixture.box', key: { name } });
const row = (code: string) => ({ kind: 'fixture.row', key: { code } });

async function publishPage(body: string): Promise<void> {
  const path = 'templates/neutral.yaml';
  writeFileSync(join(folder, path), body);
  const env = gitEnv(SAMPLE_IDENTITY);
  execFileSync('git', ['add', '--', path], { cwd: folder, env });
  execFileSync('git', ['commit', '-qm', 'Change the published projection'], { cwd: folder, env });
  const validated = validateProductManifests(folder);
  if (!validated.ok) throw new Error(validated.findings.map(one => `${one.file}:${one.line}: ${one.message}`).join('\n'));
  if (validated.value === undefined) throw new Error(`${join(folder, path)}:1: publication fixture holds no manifest`);
  await publishValidatedManifests(owner, validated.value);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-erd-projection-'));
  folder = join(root, 'product');
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  mkdirSync(join(folder, 'templates'), { recursive: true });
  writeFolderManifest(folder, MANIFEST);
  writeFileSync(join(folder, 'templates/entity.yaml'), 'template: entity\nsections: []\n');
  writeFileSync(join(folder, 'templates/neutral.yaml'), neutral(20));
  execFileSync('git', ['init', '-q'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  const read = readKinds(folder);
  if (!read.present) throw new Error('the fixture product holds no manifest');
  if (read.manifest.findings.length > 0) throw new Error(read.manifest.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  manifest = read.manifest;
  contract = withManifestContract(graphContractOf(manifest));
  owner = await createTestDatabaseOwner({ graphContract: contract });
  counter = counting(owner);
  const validation = validateProductManifests(folder);
  if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  if (validation.value !== undefined) await publishValidatedManifests(owner, validation.value);
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { ...box('a'), values: {}, ...IDENTITY },
        { ...box('b'), values: {}, ...IDENTITY },
        { ...box('c'), values: {}, ...IDENTITY },
        { ...row('a1'), values: { marks: ['PK', 'NOT NULL'] }, ...IDENTITY },
        { ...row('b1'), values: { marks: ['UNIQUE'] }, ...IDENTITY },
        { ...row('b2'), values: {}, ...IDENTITY },
        { ...row('c1'), values: {}, ...IDENTITY },
      ],
      edges: [
        { kind: 'fixture.holds', from: box('a'), to: row('a1'), values: {}, ...IDENTITY },
        { kind: 'fixture.holds', from: box('b'), to: row('b1'), values: {}, ...IDENTITY },
        { kind: 'fixture.holds', from: box('b'), to: row('b2'), values: {}, ...IDENTITY },
        { kind: 'fixture.holds', from: box('c'), to: row('c1'), values: {}, ...IDENTITY },
        { kind: 'fixture.wires', from: row('a1'), to: row('b1'), discriminator: 'first', values: {}, ...IDENTITY },
        { kind: 'fixture.wires', from: row('a1'), to: row('b1'), discriminator: 'parallel', values: {}, ...IDENTITY },
        { kind: 'fixture.wires', from: row('b2'), to: row('a1'), discriminator: 'incoming', values: {}, ...IDENTITY },
        { kind: 'fixture.wires', from: row('b1'), to: row('c1'), discriminator: 'second-hop', values: {}, ...IDENTITY },
        { kind: 'fixture.wires', from: row('a1'), to: row('a1'), discriminator: 'loop', values: {}, ...IDENTITY },
        { kind: 'fixture.wires', from: row('a1'), to: row('c1'), discriminator: 'future', validFrom: '2999-01-01T00:00:00Z', values: {}, ...IDENTITY },
        { kind: 'fixture.wires', from: row('a1'), to: row('c1'), discriminator: 'withdrawn', values: {}, ...IDENTITY },
        // The page's own entity links to two boxes: both are the picture's boxes, whatever the order of the answer.
        { kind: 'fixture.links', from: box('a'), to: box('b'), discriminator: 'to-b', values: { role: 'calls' }, ...IDENTITY },
        { kind: 'fixture.links', from: box('a'), to: box('c'), discriminator: 'to-c', values: { role: 'reads' }, ...IDENTITY },
        // A box that links to itself: the picture draws the loop, and the layout never loops the placement.
        { kind: 'fixture.links', from: box('b'), to: box('b'), discriminator: 'self', values: {}, ...IDENTITY },
        // Two constraints between the very same boxes, and the way back: a cycle and two parallel links.
        { kind: 'fixture.links', from: box('b'), to: box('c'), discriminator: 'two-a', values: { role: 'first' }, ...IDENTITY },
        { kind: 'fixture.links', from: box('b'), to: box('c'), discriminator: 'two-b', values: { role: 'second' }, ...IDENTITY },
        { kind: 'fixture.links', from: box('c'), to: box('b'), discriminator: 'back', values: {}, ...IDENTITY },
      ],
      removals: [],
    }, 1, { author: 'fixture@1' });
    await publishGraphDrafts(tx, contract, {
      vertices: [], removals: [],
      edgeRemovals: [{ kind: 'fixture.wires', from: row('a1'), to: row('c1'), discriminator: 'withdrawn', producer: IDENTITY.producer }],
    }, 1, { author: 'fixture@1' });
  });
  const ids = await owner.run(async (tx) => await tx.query<{ uid: string; entity: string; name: string | null }>(
    `SELECT n.uid::text AS uid, en.name AS entity, n.key->>'name' AS name FROM node n JOIN entity en ON en.id = n.entity_id WHERE en.name = 'fixture.box'`,
  ));
  for (const found of ids.rows) {
    if (found.name === 'a') boxA = found.uid;
  }
}, 120_000);

afterAll(async () => {
  await owner?.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('a published ERD projection', () => {
  test('render composition binds the typed route selector and uses the page role', async () => {
    const path = join(folder, 'templates/neutral.yaml');
    const original = neutral(20);
    const scoped = original.replace('sections:', 'variables:\n  scope: { type: Int, required: true }\nsections:')
      .replace('  component: diagram', '  component: diagram\n  roles: { show: [reader] }')
      .replace('lang: $lang', 'lang: $lang, context: $scope');
    try {
      await publishPage(scoped);
      const request = { entity: boxA, section: 'picture', params: { scope: '1', query: 'an unrelated address parameter' } };
      const projection = await readErdProjection(owner, { folder }, { ...request, role: 'reader' });
      expect(projection?.section).toMatchObject({ roles: { show: ['reader'] } });
      expect(projection?.edges).toHaveLength(9);
      expect(await readErdProjection(owner, { folder }, { ...request, role: 'another-role' })).toBeUndefined();
      await expect(readErdProjection(owner, { folder }, { ...request, params: { scope: 'bad' }, role: 'reader' })).rejects.toThrow(`${path}:7`);
      const { body } = await executeGraphql(owner, { folder }, { query: '{ templateFindings { file line path message } }' });
      expect(body).toMatchObject({ data: { templateFindings: [] } });
    } finally {
      await publishPage(original);
    }
  });

  test('diagnostics reject an ERD whose GraphQL query omits its continuation cursor', async () => {
    const path = join(folder, 'templates/neutral.yaml');
    const original = neutral(20);
    const changed = original.replace(/,?\s*after: \$picture_after/u, '');
    expect(changed).not.toBe(original);
    try {
      await publishPage(changed);
      const { body } = await executeGraphql(owner, { folder }, { query: '{ templateFindings { file line path message } }' });
      expect(body).toMatchObject({ data: { templateFindings: [expect.objectContaining({
        file: path, path: 'sections.picture', message: expect.stringContaining('cursor'),
      })] } });
    } finally {
      await publishPage(original);
    }
  });

  test.each([
    ['zero literal', 'first: 0', '', 5],
    ['negative literal', 'first: -1', '', 5],
    ['oversized literal', 'first: 201', '', 5],
    ['zero variable default', 'first: $size', 'variables:\n  size: { type: Int, default: 0 }\n', 7],
  ] as const)('diagnostics and rendering reject an ERD page size from a %s', async (_form, first, variables, line) => {
    const path = join(folder, 'templates/neutral.yaml');
    const original = neutral(20);
    const changed = original.replace('sections:', `${variables}sections:`).replace('first: $picture_first', first);
    const message = 'the relationProjection first argument must be an integer from 1 to 200';
    try {
      await publishPage(changed);
      const { body } = await executeGraphql(owner, { folder }, { query: '{ templateFindings { file line path message } }' });
      expect(body).toMatchObject({ data: { templateFindings: [expect.objectContaining({
        file: path, line, path: 'sections.picture', message: expect.stringContaining(message),
      })] } });
      await expect(readErdProjection(owner, { folder }, { entity: boxA, section: 'picture' }))
        .rejects.toThrow(`${path}:${line}: ${message}`);
    } finally {
      await publishPage(original);
    }
  });

  test('published ERDs page with literals and variables and use the graph default for an omitted or null size', async () => {
    const path = join(folder, 'templates/neutral.yaml');
    const original = neutral(20);
    const request = { entity: boxA, section: 'picture' };
    const baseline = await readErdProjection(owner, { folder }, request);
    expect(baseline?.edges).toHaveLength(9);
    const paged = neutral(2);
    const literal = paged.replace('first: $picture_first', 'first: 2');
    const omitted = paged.replace('first: $picture_first, ', '');
    const nullable = paged.replace('first: $picture_first', 'first: null');
    const route = paged.replace('sections:', 'variables:\n  size: { type: Int, required: true }\nsections:')
      .replace('first: $picture_first', 'first: $size');
    try {
      for (const [template, params, windows] of [
        [paged, {}, 5], [literal, {}, 5], [omitted, {}, 1], [nullable, {}, 1], [route, { size: '2' }, 5],
      ] as const) {
        await publishPage(template);
        const { body } = await executeGraphql(owner, { folder }, { query: '{ templateFindings { file line path message } }' });
        expect(body).toMatchObject({ data: { templateFindings: [] } });
        const before = counter.windows();
        expect((await readErdProjection(counter.owner, { folder }, { ...request, params }))?.edges).toEqual(baseline?.edges);
        expect(counter.windows() - before).toBe(windows);
      }
      const before = counter.windows();
      await expect(readErdProjection(counter.owner, { folder }, { ...request, params: { size: '0' } }))
        .rejects.toThrow(`${path}:7: the relationProjection first argument must be an integer from 1 to 200`);
      expect(counter.windows() - before).toBe(0);
    } finally {
      await publishPage(original);
    }
  });

  test('the local projection pages the centre, direct neighbours and original directed links', async () => {
    const query = `query Projection($id: ID!, $after: String, $lang: String) {
      relationProjection(id: $id, mode: NEIGHBORS, fieldOwner: {edge: "fixture.holds", direction: IN},
        link: "fixture.wires", first: 2, after: $after, lang: $lang) {
        edges { node { rowType entity { id label } ownerId edgeId discriminator fromId toId } }
        pageInfo { endCursor hasNextPage }
        totalCount
      }
    }`;
    type Row = { rowType: string; entity: { id: string; label: string } | null; ownerId: string | null; edgeId: string | null; discriminator: string | null; fromId: string | null; toId: string | null };
    type Projection = { edges: { node: Row }[]; pageInfo: { endCursor: string | null; hasNextPage: boolean }; totalCount: number };
    const read = async (after: string | null = null, lang = 'en') => {
      const result = await executeGraphql(owner, { manifest, folder }, { query, variables: { id: boxA, after, lang } });
      return result.body as MessageBody;
    };
    const rows: Row[] = [];
    let firstCursor: string | null = null;
    let after: string | null = null;
    for (let index = 0; index < 5; index++) {
      const answer = await read(after);
      expect(answer.errors).toBeUndefined();
      const page = (answer.data as { relationProjection: Projection }).relationProjection;
      expect(page.totalCount).toBe(9);
      rows.push(...page.edges.map(edge => edge.node));
      firstCursor ??= page.pageInfo.endCursor;
      if (!page.pageInfo.hasNextPage) break;
      expect(page.pageInfo.endCursor).not.toBe(after);
      after = page.pageInfo.endCursor;
    }
    expect(rows.filter(row => row.rowType === 'BOX').map(row => row.entity?.label).sort()).toEqual(['a', 'b']);
    const fields = new Map(rows.filter(row => row.rowType === 'FIELD').map(row => [row.entity?.id, row.entity?.label]));
    expect([...fields.values()].sort()).toEqual(['a1', 'b1', 'b2']);
    expect(rows.filter(row => row.rowType === 'LINK').map(row => [row.discriminator, fields.get(row.fromId!), fields.get(row.toId!)]).sort())
      .toEqual([['first', 'a1', 'b1'], ['incoming', 'b2', 'a1'], ['loop', 'a1', 'a1'], ['parallel', 'a1', 'b1']]);
    expect(new Set(rows.filter(row => row.rowType === 'LINK').map(row => row.edgeId)).size).toBe(4);
    expect((await read(firstCursor, 'ru')).errors?.[0]?.message).toContain('/after');
    const invalid = await executeGraphql(owner, { manifest, folder }, { query: query.replace('fixture.wires', 'fixture.links'), variables: { id: boxA } });
    expect((invalid.body as MessageBody).errors?.[0]?.message).toContain('/link');
    await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { vertices: [{ ...box('unrelated'), values: {}, ...IDENTITY }], edges: [], removals: [] }, 1, { author: 'fixture@1' });
    });
    expect((await read(firstCursor)).errors?.[0]?.message).toContain('/after');
  });

  test('the published section batches one SQL projection window per page at both graph sizes', async () => {
    const read = async () => {
      const before = counter.statements();
      const window = counter.windows();
      const held = await readErdProjection(counter.owner, { folder }, { entity: boxA, section: 'picture', lang: 'en' });
      if (held === undefined) throw new Error(`${import.meta.path}:382: the graph did not resolve its ERD section`);
      const model = erdOf(held.edges, { title: 'Fixture', lang: 'en', base: '', subject: boxA });
      return { model, rows: held.edges.length, windows: counter.windows() - window, statements: counter.statements() - before };
    };
    await read();
    const small = await read();
    expect(small.rows).toBe(9);
    expect(small.model.document.entities).toHaveLength(2);
    expect(small.model.document.cards).toHaveLength(1);
    expect(small.model.document.relationships).toHaveLength(3);
    expect(small.windows).toBe(1);
    expect(await readErdProjection(counter.owner, { folder }, { entity: boxA, section: 'unpublished' })).toBeUndefined();

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      const extra = Array.from({ length: 10 }, (_, at) => ({ box: box(`extra-${at}`), row: row(`extra-${at}-row`) }));
      await publishGraphDrafts(tx, contract, {
        vertices: extra.flatMap(one => [{ ...one.box, ...IDENTITY }, { ...one.row, ...IDENTITY }]),
        edges: extra.flatMap(one => [
          { kind: 'fixture.holds', from: one.box, to: one.row, ...IDENTITY },
          { kind: 'fixture.wires', from: row('a1'), to: one.row, ...IDENTITY },
        ]),
        removals: [],
      }, 1, { author: 'fixture@1' });
    });
    // A larger page reads the same quantity of SQL windows despite having many more entities.
    await publishPage(neutral(65));
    await read();
    const large = await read();
    expect(large.rows).toBe(39);
    expect(large.model.document.entities).toHaveLength(12);
    expect(large.windows).toBe(1);
    expect(large.statements).toBe(small.statements);

    await publishPage(neutral(5));
    await read();
    const paged = await read();
    expect(paged.model).toEqual(large.model);
    expect(paged.windows).toBe(8);
    // Each continuation also resolves its snapshot selectors and batches entity labels for that window.
    expect(paged.statements - large.statements).toBeLessThanOrEqual(7 * (paged.windows - large.windows));
    console.info(`ERD projection rows / windows / SQL: ${small.rows}/${small.windows}/${small.statements}, ${large.rows}/${large.windows}/${large.statements}, ${paged.rows}/${paged.windows}/${paged.statements}`);
  }, 120_000);
});

const MEMBER_STEP = '{edge: "fixture.member", direction: OUT}';
const FIELD_STEP = '{edge: "fixture.holds", direction: IN}';

test('the aggregate counts one target across two distinct intermediate rows', async () => {
  const parent = box('convergence-root');
  const members = ['convergence-left', 'convergence-right'].map(box);
  const target = box('convergence-target');
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [parent, ...members, target].map(ref => ({ ...ref, ...IDENTITY })),
      edges: members.flatMap(member => [
        { kind: 'fixture.member', from: member, to: parent, ...IDENTITY },
        { kind: 'fixture.links', from: member, to: target, discriminator: 'converges', ...IDENTITY },
      ]),
      removals: [],
    });
  });
  const { rows: [identity] } = await owner.run(tx => tx.query<{ uid: string }>(
    "SELECT uid::text FROM node WHERE key->>'name'='convergence-root'",
  ));

  // The writer's single-owner constraint would prevent convergence. Use its real many-to-many rows with a narrowed
  // read declaration to exercise the defensive SQL aggregate over both paths without invalidating the stored graph.
  const edges = new Map(manifest.edges);
  const link = edges.get('fixture.links')!;
  edges.set(link.name, { ...link, repeats: false, cardinality: { ...link.cardinality, from: 'optional' } });
  const readManifest: KindsManifest = { ...manifest, edges };
  const links = '{edge: "fixture.links", direction: IN}';
  const answer = await executeGraphql(owner, { folder, manifest: readManifest }, { query: `query ($id: ID!) {
    entity(id: $id) { relationCountAggregate(members: ${MEMBER_STEP}, fieldOwner: ${links}) }
    relationProjection(id: $id, mode: MEMBERS, members: ${MEMBER_STEP}, fieldOwner: ${links}) {
      edges { node { rowType ownerId entity { id } } }
    }
  }`, variables: { id: identity!.uid } });
  expect(answer.body.errors).toBeUndefined();
  const data = answer.body.data as {
    entity: { relationCountAggregate: number };
    relationProjection: { edges: { node: { rowType: string; ownerId: string; entity: { id: string } } }[] };
  };
  const fields = data.relationProjection.edges.map(({ node }) => node).filter(node => node.rowType === 'FIELD');
  expect(fields).toHaveLength(2);
  expect(new Set(fields.map(node => node.ownerId)).size).toBe(2);
  expect(new Set(fields.map(node => node.entity.id)).size).toBe(1);
  expect(data.entity.relationCountAggregate).toBe(1);
});

test('the ownership count deduplicates canonical targets and observes time and context selectors', async () => {
  const parent = box('count-parent');
  const children = ['count-first', 'count-second'].map(box);
  const shared = [row('count-canonical'), row('count-alias')] as const;
  const later = row('count-later');
  const future = row('count-future');
  const link = (owner: ReturnType<typeof box>, child: ReturnType<typeof row>) =>
    ({ kind: 'fixture.holds', from: owner, to: child, ...IDENTITY });
  const content = 'The two source records describe the same row.';
  const evidence = { kind: 'system.content-snapshot', key: { digest: createHash('sha256').update(content).digest('hex') } };
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [
        ...[parent, ...children, later, future].map(ref => ({ ...ref, ...IDENTITY })),
        ...shared.map(ref => ({ ...ref, values: { marks: ['same row'] }, ...IDENTITY })),
        { ...evidence, values: { content }, ...IDENTITY },
      ],
      edges: [
        ...children.map(child => ({ kind: 'fixture.member', from: child, to: parent, ...IDENTITY })),
        ...shared.map(child => link(children[1]!, child)),
        { ...link(children[0]!, future), validFrom: '2099-01-01T00:00:00Z' },
      ],
      removals: [],
    });
  });
  const id = await owner.run(async tx => (await tx.query<{ uid: string }>(
    `SELECT uid::text FROM node WHERE key->>'name'='count-parent'`,
  )).rows[0]!.uid);
  const count = `{ relationCountAggregate(members: ${MEMBER_STEP}, fieldOwner: ${FIELD_STEP}) }`;
  const beforeMerge = await executeGraphql(owner, { folder }, { query: `{ entity(id: "${id}") ${count} }` });
  expect(beforeMerge.body).toEqual({ data: { entity: { relationCountAggregate: 2 } } });

  const scope = await owner.transaction('write', async tx => (await startupBinding(tx, contract, 'fixture-host')).binding.productUid);
  const source = await registerSystemSource(owner, contract, { type: 'plugin', installationKey: 'count-merge', scope, version: '1' });
  const binding = bindGraphProducer(owner, contract, {
    principal: source.principal, vertices: { 'fixture.row': ['marks'] }, edges: {}, actions: ['assert', 'merge'],
  });
  await owner.transaction('write', async tx => {
    await activateGraphProducer(tx, contract, binding);
    const { rows } = await tx.query<{ code: string; uid: string }>(`
      SELECT n.key->>'code' AS code, n.uid::text AS uid
      FROM node n JOIN entity e ON e.id=n.entity_id
      WHERE e.name='fixture.row' AND n.key->>'code'=ANY($1::text[])
    `, [shared.map(ref => ref.key.code)]);
    const ids = new Map(rows.map(({ code, uid }) => [code, uid]));
    const merge = await resolveDuplicate(tx, contract, binding, {
      members: [{ ...shared[0], uid: ids.get(shared[0].key.code)! }, { ...shared[1], uid: ids.get(shared[1].key.code)! }],
      signals: { kind: 'fixture.row', name: 'code', synonyms: 'marks', edges: ['fixture.holds'] },
      decision: 'sure', reason: 'The source identifies the same row', evidence: [{ target: evidence }],
    });
    expect(merge.kind).toBe('system.merge');
  });
  const pinned = Number(await owner.transaction('write', tx => pinContext(tx, '1', 'count-fixture')));
  const earlier = await owner.run(async tx => (await tx.query<{ now: string }>(
    `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now`,
  )).rows[0]!.now);
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: [], edges: [link(children[0]!, later)], removals: [] });
  });
  const answer = await executeGraphql(owner, { folder }, { query: `query ($id: ID!, $context: Int!, $earlier: DateTime!) {
    current: entity(id: $id) ${count}
    pinned: entity(id: $id, context: $context) ${count}
    historical: entity(id: $id, recordedAt: $earlier) ${count}
    future: entity(id: $id, validAt: "2100-01-01T00:00:00Z") ${count}
    empty: entity(id: "${boxA}") ${count}
  }`, variables: { id, context: pinned, earlier } });
  expect(answer.body.errors).toBeUndefined();
  expect(answer.body.data).toEqual({
    current: { relationCountAggregate: 2 }, pinned: { relationCountAggregate: 1 }, historical: { relationCountAggregate: 1 },
    future: { relationCountAggregate: 3 }, empty: { relationCountAggregate: 0 },
  });
});

test.each([
  [MEMBER_STEP, '{edge: "fixture.absent", direction: OUT}', '/fieldOwner'],
  [MEMBER_STEP, '{edge: "system.assertion-subject", direction: OUT}', '/fieldOwner'],
  [MEMBER_STEP, '{edge: "fixture.links", direction: OUT}', '/fieldOwner'],
  [FIELD_STEP, FIELD_STEP, '/members'],
])('the ownership count refuses invalid steps (%s, %s)', async (members, fieldOwner, path) => {
  const answer = await executeGraphql(owner, { folder }, { query: `{
    entity(id: "${boxA}") { relationCountAggregate(members: ${members}, fieldOwner: ${fieldOwner}) }
  }` });
  expect(answer.body.errors?.[0]?.extensions).toMatchObject({ code: 'SCHEMA_INVALID', path });
});

test('the ownership count refuses a parent of the wrong kind', async () => {
  const answer = await executeGraphql(owner, { folder }, { query: `{
    entityByKey(kind: "fixture.row", key: {code: "a1"}) {
      relationCountAggregate(members: ${MEMBER_STEP}, fieldOwner: ${FIELD_STEP})
    }
  }` });
  expect(answer.body.errors?.[0]?.extensions).toMatchObject({
    code: 'SCHEMA_INVALID', path: '/members', expected: 'an ownership step owned by fixture.row',
  });
});
