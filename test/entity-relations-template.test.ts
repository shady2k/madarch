/**
 * The neutral template of the entity-relations block (madarch-47vw.18): a product that declares no SQL at all — two
 * fixture kinds and the two relations between them — names the generic section, and the page it draws composes one
 * operation the schema accepts. The case then reads the picture the same way the browser does and holds the block's
 * promises: every box, row and link the answer holds is drawn — the loop of a box that links to itself and two
 * constraints between the same ends included — a page cut short is counted rather than shown as the whole picture, and
 * the read costs the same number of statements for a picture ten times larger: the block asks no question per box.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseOwner, OuterTransaction } from '../src/adapters/database-owner.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { readKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { executeGraphql, type MessageBody } from '../src/graph/graphql-execute.js';
import { graphqlSchemaOf } from '../src/graphql/schema.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { buildSchema, parse, validate } from 'graphql';
import { composePage, splitResponse, type Bootstrap, type PageComposition } from '../src/page-contract/index.js';
import type { TemplateFinding } from '../src/page-contract/validate.js';
import { relationsOf, type RelationModel } from '../wiki/app/src/components/entity-relations-model.js';
import { readFolderTemplates, readTemplatesOf, type HeldTemplates } from './page-templates-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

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

/**
 * The neutral template: the page's own entity links to boxes, each box holds rows, and each box links to boxes again.
 * Both nested connections stand inside the box node — the deepest a page may ask at the graph's seven levels (decision
 * 0036, section 5) — so the block reads what the question answered and asks nothing itself. Every link row carries the
 * edge it is (`edgeId`), so the picture keeps two constraints between the same ends apart.
 */
const neutral = (first: number): string => `template: neutral
extends: entity
records: [fixture.box]
sections:
- id: picture
  component: entity-relations
  title:
    en: Picture
    ru: Схема
  'on': root
  query: |
    related(id: $id, edge: "fixture.links", inverse: false, kinds: ["fixture.box"], first: ${String(first)}, orderBy: [{field: "name"}]) {
      edges {
        node {
          id
          kind
          label
          members: related(edge: "fixture.holds", inverse: false, kinds: ["fixture.row"], first: 10, orderBy: [{field: "code"}]) {
            edges { node { id kind label ... on KindFixtureRow { code marks } } }
            pageInfo { hasNextPage }
            totalCount
          }
          links: related(edge: "fixture.links", inverse: false, kinds: ["fixture.box"], first: 10) {
            edges { node { id kind label } edgeId }
            pageInfo { hasNextPage }
            totalCount
          }
        }
      }
      pageInfo { hasNextPage endCursor }
      totalCount
    }
  params:
    nodesPath: edges
    nodePath: node
    fieldsPath: node.members.edges
    fieldPath: node
    fieldMarksPath: node.marks
    nodeEdgesPath: node.links.edges
    edgeToPath: node.id
    edgeIdPath: edgeId
    emptyText:
      en: Nothing links to this box.
      ru: С этим блоком ничего не связано.
`;

const IDENTITY = { producer: 'fixture', producerVersion: '1' };

/** An owner whose statements are counted, so a batch is told apart from a question per row. */
function counting(owner: DatabaseOwner): { owner: DatabaseOwner; statements: () => number } {
  let count = 0;
  const wrap = (transaction: OuterTransaction): OuterTransaction => ({
    ...transaction,
    query: <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => { count += 1; return transaction.query<Row>(sql, values); },
  });
  return {
    owner: {
      ...owner,
      transaction: (kind, work) => owner.transaction(kind, (transaction) => work(wrap(transaction))),
      run: (work) => owner.run((transaction) => work(wrap(transaction))),
    },
    statements: () => count,
  };
}

let root = '';
let folder = '';
let owner: DatabaseOwner;
let counter: { owner: DatabaseOwner; statements: () => number };
let manifest: KindsManifest;
let contract: ReturnType<typeof withManifestContract>;
let held: HeldTemplates;
let boxA = '';

const box = (name: string) => ({ kind: 'fixture.box', key: { name } });
const row = (code: string) => ({ kind: 'fixture.row', key: { code } });

/** The picture one page asks: its composition, and the model the browser builds out of the answer. */
async function page(first: number): Promise<{ composition: PageComposition; model: RelationModel }> {
  writeFileSync(join(folder, 'templates/neutral.yaml'), neutral(first));
  const validation = validateProductManifests(folder);
  if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  if (validation.value !== undefined) await publishValidatedManifests(owner, validation.value);
  held = await owner.transaction('snapshot', (tx) => readTemplatesOf(tx, manifest));
  const bootstrap: Bootstrap = {
    structureRevision: 'r1',
    language: 'en',
    home: null,
    catalogueTemplate: 'entity',
    templates: held.templates.templates.map((one) => ({ name: one.name, body: one.body })),
    recordTemplates: [{ kind: 'fixture.box', template: 'neutral' }],
    ownTemplates: [],
    roles: [],
    roleLeads: [],
  };
  const composition = composePage(bootstrap, { kind: 'fixture.box', id: boxA });
  if (composition.operation !== '') {
    const schema = buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
    const said = validate(schema, parse(composition.operation));
    if (said.length > 0) throw new Error(`the operation does not fit the schema: ${said.map((one) => one.message).join('; ')}`);
  }
  if (composition.operation === '') {
    throw new Error(`the page composed no operation; templates are ${held.templates.templates.map((one) => one.name).join(', ') || 'none'}, findings ${JSON.stringify(composition.findings)}`);
  }
  const answer = await executeGraphql(counter.owner, { manifest, folder }, { query: composition.operation, variables: composition.variables });
  const body = answer.body as MessageBody;
  if (body.errors !== undefined) throw new Error(`HTTP ${String(answer.status)}: ${body.errors.map((error) => error.message).join('; ')}`);
  const section = composition.sections.find((one) => one.component === 'entity-relations');
  if (section === undefined) throw new Error(`the page holds no picture: ${composition.sections.map((one) => one.component).join(', ')}`);
  return { composition, model: relationsOf(splitResponse(composition, body.data as Record<string, unknown>)[section.id], section.params) };
}

const findings = (composition: PageComposition): readonly TemplateFinding[] => composition.findings;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-entity-relations-template-'));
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

describe('the neutral template of the entity-relations block', () => {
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

  test('the product’s own template names the block, and the contract accepts every parameter it states', () => {
    const read = readFolderTemplates(folder);
    expect(read.findings).toEqual([]);
    expect(read.files.map((one) => one.name)).toEqual(['entity', 'neutral']);
  });

  test('the page composes one operation, and the picture it answers holds every box, row and link', async () => {
    const { composition, model } = await page(20);
    expect(findings(composition)).toEqual([]);
    expect(composition.sections.map((one) => one.component)).toEqual(['entity-relations']);
    // The page's entity links to two boxes; each holds its own rows. The loop of the box that links to itself is a row of
    // its own answer now, and the two constraints between the same two boxes are two links — not one folded into the other.
    expect(model.nodes.map((one) => [one.label, one.fields.map((field) => [field.label, field.marks])])).toEqual([
      ['b', [['b1', ['UNIQUE']], ['b2', []]]],
      ['c', [['c1', []]]],
    ]);
    const byId = new Map(model.nodes.map((one) => [one.id, one.label]));
    const links = model.edges.map((edge) => [byId.get(edge.from.node) ?? edge.from.node, edge.from.field ?? '', byId.get(edge.to.node) ?? edge.to.node]);
    expect(links).toEqual(expect.arrayContaining([
      ['b', '', 'b'],
      ['b', '', 'c'],
      ['b', '', 'c'],
      ['c', '', 'b'],
    ]));
    // Every drawn link is its own edge of the graph, and no two links share an identity.
    const ids = model.edges.map((edge) => edge.id);
    expect(ids.every((id) => typeof id === 'string' && id !== '')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(model.missing).toEqual({ rows: 0, edges: 0, pages: 0 });
  });

  test('ten times the picture is drawn whole, and the read costs the statements of one picture', async () => {
    const { composition } = await page(20);
    // A read first builds the schema its own templates published; only the reads after it are compared.
    const read = async (): Promise<{ nodes: number; total: number; statements: number }> => {
      const before = counter.statements();
      const answer = await executeGraphql(counter.owner, { manifest, folder }, { query: composition.operation, variables: composition.variables });
      const body = answer.body as MessageBody;
      if (body.errors !== undefined) throw new Error(JSON.stringify(body.errors));
      const section = composition.sections[0]!;
      const data = splitResponse(composition, body.data as Record<string, unknown>)[section.id] as { totalCount: number };
      return {
        nodes: relationsOf(data, section.params).nodes.length,
        total: Number(data.totalCount),
        statements: counter.statements() - before,
      };
    };
    await read();
    const small = await read();
    expect(small.total).toBe(2);
    await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          ...Array.from({ length: 10 }, (_, at) => ({ ...box(`ten-${String(at)}`), values: {}, ...IDENTITY })),
          ...Array.from({ length: 10 }, (_, at) => ({ ...row(`ten-${String(at)}-row`), values: {}, ...IDENTITY })),
        ],
        edges: [
          ...Array.from({ length: 10 }, (_, at) => ({ kind: 'fixture.links', from: box('a'), to: box(`ten-${String(at)}`), discriminator: `ten-${String(at)}`, values: {}, ...IDENTITY })),
          ...Array.from({ length: 10 }, (_, at) => ({ kind: 'fixture.holds', from: box(`ten-${String(at)}`), to: row(`ten-${String(at)}-row`), values: {}, ...IDENTITY })),
        ],
        removals: [],
      }, 1, { author: 'fixture@1' });
    });
    const large = await read();
    // Ten times the boxes, all of them asked for and all of them drawn: the page cuts nothing quietly.
    expect(large.total).toBe(12);
    expect(large.nodes).toBe(12);
    const drawn = (await page(20)).model;
    expect(drawn.nodes).toHaveLength(12);
    expect(drawn.nodes.filter((node) => node.label.startsWith('ten-')).every((node) => node.fields.length === 1)).toBe(true);
    expect(drawn.missing).toEqual({ rows: 0, edges: 0, pages: 0 });
    // What the read costs: the section asks one root field, and every connection under every box is answered by the one
    // statement its level shares — the boxes' rows and their links are each read once for the whole picture, so a hundred
    // boxes cost what one costs. A read that grew with the picture would be a question per box, which this case refuses.
    expect(large.statements).toBe(small.statements);
  }, 120_000);

  test('a list the question cut short is counted, never shown as the whole picture', async () => {
    // The page's own box links to two others, so a page of one box leaves one out: the fixture itself cuts the list.
    const { model } = await page(1);
    expect(model.nodes).toHaveLength(1);
    expect(model.missing.pages).toBeGreaterThanOrEqual(1);
  });
});
