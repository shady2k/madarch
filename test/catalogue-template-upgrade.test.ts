/**
 * A product whose catalogue template is the one the previous engine shipped (ALX-3071, review ALX-3086): the stock
 * template bound the `catalogue` section without a query, so the component read the frame's compact navigation and the
 * page listed only the kinds the product holds. The engine adapts that published body while reading it, so the page the
 * app composes for `/p/catalogue` asks for the catalogue's own index, every declared kind arrives as a row, and the
 * product's bytes stay exactly as its author wrote them.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSchema, parse, validate } from 'graphql';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { executeGraphql, type MessageBody } from '../src/graph/graphql-execute.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { graphqlSchemaOf } from '../src/graphql/schema.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { composePage, splitResponse, type Bootstrap, type PageComposition } from '../src/page-contract/index.js';
import { upgradeStockCatalogue } from '../src/graph/stock-catalogue-upgrade.js';
import { readTemplate, upgradeLegacySearch } from '../src/page-contract/template.js';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';
import { byCodePoint } from '../src/model/order.js';
import { createTestDatabaseOwner } from './test-database.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

const LEGACY = readFileSync(join(import.meta.dir, 'fixtures/legacy-catalogue-template/catalogue.yaml'), 'utf8');
const FIXTURES = join(import.meta.dir, 'graphql');

/** A kind the demo declares with the policy `none` and no graph contract: listed, available to connect, no page. */
const AVAILABLE = `id: demo.available
purpose: structure
definition: A kind the demo declares and does not take.
sources: [https://example.test/standard]
acquisition: [document]
relation-constraints: {out: [], in: []}
template-policy: none
labels:
  en: {one: Available, many: Available kinds}
  ru: {one: Доступный, many: Доступные виды}
description:
  en: A kind the demo declares and does not take.
  ru: Вид, который демо объявляет, но не берёт.
`;

/** A kind the demo takes with the policy `none` and a graph contract: it holds records and still opens no page. */
const CONTRACTED = `id: demo.contract
purpose: structure
definition: A kind the demo takes as data only.
sources: [https://example.test/standard]
acquisition: [document]
relation-constraints: {out: [], in: []}
template-policy: none
source: graph
title: code
labels:
  en: {one: Contract, many: Contracts}
  ru: {one: Контракт, many: Контракты}
description:
  en: A kind the demo takes as data only.
  ru: Вид, который демо берёт только как данные.
fields:
  - {name: code, type: text, producers: [agent]}
key: [code]
`;

let root = '';
let folder = '';
let owner: DatabaseOwner;
let manifest: KindsManifest;
let bootstrap: Bootstrap;

async function graphql(query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const answer = await executeGraphql(owner, { folder, manifests }, { query, ...(variables === undefined ? {} : { variables }) });
  const body = answer.body as MessageBody;
  if (body.errors !== undefined) throw new Error(`${folder}:1: GraphQL HTTP ${String(answer.status)}: ${JSON.stringify(body.errors)}`);
  return body.data as Record<string, unknown>;
}

const manifests = new Map<string, KindsManifest>();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-catalogue-upgrade-'));
  folder = join(root, 'product');
  mkdirSync(join(folder, 'madarch/kinds/demo/core'), { recursive: true });
  mkdirSync(join(folder, 'templates'), { recursive: true });
  writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: 1e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d33\nname: Catalogue upgrade\n');
  writeFileSync(join(folder, 'madarch/catalog.yaml'), readFileSync(join(FIXTURES, 'fixture-product-catalog.yaml'), 'utf8'));
  for (const name of ['demo.file', 'demo.repository']) {
    writeFileSync(join(folder, 'madarch/kinds/demo/core', `${name}.yaml`), readFileSync(join(FIXTURES, `fixture-product-${name}.yaml`), 'utf8'));
  }
  writeFileSync(join(folder, 'madarch/kinds/demo/core/demo.available.yaml'), AVAILABLE);
  writeFileSync(join(folder, 'madarch/kinds/demo/core/demo.contract.yaml'), CONTRACTED);
  writeFileSync(join(folder, 'templates/entity.yaml'), 'template: entity\nsections: []\n');
  // The product was made before the catalogue's index existed: its stock template is the previous engine's body.
  writeFileSync(join(folder, 'templates/catalogue.yaml'), LEGACY);
  const git = gitEnv(SAMPLE_IDENTITY);
  execFileSync('git', ['init', '-q'], { cwd: folder, env: git });
  execFileSync('git', ['add', '-A'], { cwd: folder, env: git });
  execFileSync('git', ['commit', '-qm', 'keep the catalogue template the previous engine shipped'], { cwd: folder, env: git });
  const validation = validateProductManifests(folder);
  if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  if (validation.value === undefined) throw new Error(`${join(folder, 'madarch/catalog.yaml')}:1: the fixture manifest is missing`);
  manifest = validation.value.manifest;
  owner = await createTestDatabaseOwner({ graphContract: withManifestContract(graphContractOf(manifest)) });
  await publishValidatedManifests(owner, validation.value);
  bootstrap = ((await graphql(`{ bootstrap { structureRevision language home { id kind template } catalogueTemplate templates { name body } recordTemplates { kind template } ownTemplates { id template } roles roleLeads { role lead } } }`)) as { bootstrap: Bootstrap }).bootstrap;
}, 60_000);

afterAll(async () => {
  await owner?.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

test('the published body of the previous catalogue template gains its own index, and the product keeps its bytes', () => {
  const held = bootstrap.templates.find((template) => template.name === 'catalogue');
  expect(held).toBeDefined();
  // The body the app composes with carries the section's root selection.
  expect(held!.body).toContain('catalogueIndex(lang: $lang)');
  expect(held!.body).toContain('on: root');
  // Its header stops naming the page by the product's own name and starts the trail at the product (ALX-3088).
  expect(held!.body).toContain('productCrumb: true');
  expect(held!.body).not.toContain('home(lang: $lang)');
  expect(held!.body).toContain('title: { en: Entity catalogue, ru: Каталог сущностей }');
  // The product's file is not rewritten behind its author: the graph holds the authored bytes, the engine adapts them.
  expect(readFileSync(join(folder, 'templates', 'catalogue.yaml'), 'utf8')).toBe(LEGACY);
});

test('the catalogue the starter set publishes states one localized heading and no product name', () => {
  // The file a product is made from, not only the engine that reads it: a page's heading comes from its template.
  const read = readTemplate(CATALOG_FILES['templates/pages/catalogue.yaml']!, { name: 'catalogue' });
  expect(read.findings).toEqual([]);
  const header = read.template?.sections.find((one) => one.id === 'header');
  expect(header).toMatchObject({ component: 'header', params: { productCrumb: true } });
  expect(header?.query).toBeUndefined();
  expect(header?.params['titlePath']).toBeUndefined();
  expect(header?.title).toEqual({ en: 'Entity catalogue', ru: 'Каталог сущностей' });
  // The catalogue section keeps the index the first slice gave it.
  expect(read.template?.sections.find((one) => one.id === 'catalogue')?.query).toContain('catalogueIndex');
});

test('the previous catalogue header is adapted once, and a header its author changed keeps its own words', () => {
  const upgraded = upgradeStockCatalogue('catalogue', LEGACY);
  expect(upgraded).toContain('productCrumb: true');
  expect(upgraded).not.toContain('home(lang: $lang)');
  expect(upgraded).toContain('title: { en: Entity catalogue, ru: Каталог сущностей }');
  // A second pass changes nothing: the header is written once.
  expect(upgradeStockCatalogue('catalogue', upgraded)).toBe(upgraded);
  // A header the product gave a field of its own keeps both its query and its parameters.
  const authored = LEGACY.replace('      titlePath: label\n', '      titlePath: label\n      kindPath: kind\n');
  const kept = upgradeStockCatalogue('catalogue', authored);
  expect(kept).toContain('home(lang: $lang)');
  expect(kept).toContain('titlePath: label');
  expect(kept).toContain('kindPath: kind');
  expect(kept).not.toContain('productCrumb');
  // And a body that names another heading keeps it.
  const renamed = LEGACY.replace('title: { en: Entity catalogue, ru: Каталог сущностей }', 'title: { en: Product kinds, ru: Виды продукта }');
  expect(upgradeStockCatalogue('catalogue', renamed)).toContain('en: Product kinds');
});

test('the catalogue page of a product with the previous template asks for the index and shows every declared kind', async () => {
  const composition = composePage(bootstrap, { template: 'catalogue' });
  expect(composition.findings).toEqual([]);
  expect(composition.operation).toContain('catalogueIndex');
  // The header asks the graph nothing: its heading is the template's own, and its trail's first stop is the product.
  expect(composition.sections.find((one) => one.id === 'header')?.query).toBeUndefined();
  expect(composition.sections.find((one) => one.id === 'header')?.params).toEqual({ productCrumb: true });
  const schema = buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
  expect(validate(schema, parse(composition.operation)).map((error) => error.message)).toEqual([]);
  const answer = await graphql(composition.operation, composition.variables);
  const data = splitResponse(composition as PageComposition, answer) as { catalogue: { kinds: Record<string, unknown>[]; groups: { name: string }[] } };
  const declared = new Set([...manifest.kinds.keys(), ...(manifest.catalog?.kinds.keys() ?? [])]);
  // Every kind the product declares stands once, in code point order: the rows a reader searches and filters.
  expect(data.catalogue.kinds.map((one) => String(one['key']))).toEqual([...declared].sort(byCodePoint));
  // The product holds the kinds its policy shows — the old navigation's compact set — and lists the rest as available.
  const connected = [...manifest.kinds.values()].filter((kind) => kind.templatePolicy !== 'none').map((kind) => kind.name).sort(byCodePoint);
  const inProduct = data.catalogue.kinds.filter((one) => one['inProduct'] === true).map((one) => one['key']);
  expect(inProduct).toEqual(connected);
  expect(inProduct).toEqual(['demo.file', 'demo.repository']);
  // A kind the product holds opens its page; a kind declared with the policy `none` says it is available to connect.
  const file = data.catalogue.kinds.find((one) => one['key'] === 'demo.file');
  expect(file).toMatchObject({ inProduct: true, templatePolicy: 'page', entryId: expect.any(String) });
  // A `none` kind the product does not take, and a `none` kind it takes with a graph contract: both only available.
  for (const key of ['demo.available', 'demo.contract']) {
    expect(data.catalogue.kinds.find((one) => one['key'] === key)).toMatchObject({ inProduct: false, templatePolicy: 'none', entryId: null });
  }
  // The rows of a group stand in code point order of their names, and the groups are the manifest's, in its order.
  expect(data.catalogue.kinds.map((one) => String(one['key']))).toEqual(['demo.available', 'demo.contract', 'demo.file', 'demo.repository']);
  expect(data.catalogue.groups.map((one) => one['name'])).toEqual([...manifest.groups.keys()]);
});

test('the upgrade keeps every authored byte and touches no section the product bound itself', () => {
  const authored = LEGACY
    .replace('title: { en: Entity catalogue, ru: Каталог сущностей }', 'title: { en: Product kinds, ru: Виды продукта }')
    .replace('template: catalogue', '# A product-maintained comment.\ntemplate: catalogue');
  const upgraded = upgradeStockCatalogue('catalogue', authored);
  expect(upgraded).toContain('# A product-maintained comment.');
  expect(upgraded).toContain('en: Product kinds');
  expect(upgraded).toContain('catalogueIndex(lang: $lang)');
  // A second pass changes nothing: the selection is written once.
  expect(upgradeStockCatalogue('catalogue', upgraded)).toBe(upgraded);
  // A section the product already gave a query, or placed on the subject, is its own binding: only the stock header is
  // adapted, and the authored section is left as its author wrote it (ALX-3088).
  const ownQuery = LEGACY.replace('    after: header\n', '    after: header\n    on: root\n    query: |\n      navigation { kinds { kind } }\n');
  const held = upgradeStockCatalogue('catalogue', ownQuery);
  expect(held).toContain('navigation { kinds { kind } }');
  expect(held).toContain('productCrumb: true');
  expect(held).not.toContain('catalogueIndex');
  const onSubject = LEGACY.replace('    after: header\n', '    on: subject\n    after: header\n');
  const placed = upgradeStockCatalogue('catalogue', onSubject);
  expect(placed).toContain('on: subject');
  expect(placed).toContain('productCrumb: true');
  // A product that removed the section keeps its shape: no index is written into a page that has no catalogue section.
  const removed = LEGACY.replace('  - id: catalogue\n    component: catalogue\n    after: header\n', '');
  expect(upgradeStockCatalogue('catalogue', removed)).not.toContain('catalogueIndex');
  expect(upgradeStockCatalogue('catalogue', removed)).toContain('- id: dependencies');
  // And a template of another name is another page: nothing of the catalogue is written into it.
  expect(upgradeStockCatalogue('entity', LEGACY)).toBe(LEGACY);
});

test('the previous results template uses REST after publication without rewriting the source', () => {
  const legacy = `template: search
variables:
  text: { type: String!, default: '' }
sections:
  - id: results
    component: search
    on: root
    query: |
      searchGroups(text: $text, perKind: 20, lang: $lang) { kind count }
    params: {}
`;
  const upgraded = upgradeLegacySearch(legacy, 'search');
  expect(legacy).toContain('searchGroups');
  expect(upgradeLegacySearch(upgraded, 'search')).toBe(upgraded);
  const template = readTemplate(upgraded, { name: 'search' });
  expect(template.findings).toEqual([]);
  expect(template.template?.sections[0]).toMatchObject({ component: 'search', params: { results: true } });
  expect(template.template?.sections[0]?.query).toBeUndefined();
});
