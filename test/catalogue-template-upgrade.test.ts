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
  // The product's file is not rewritten behind its author: the graph holds the authored bytes, the engine adapts them.
  expect(readFileSync(join(folder, 'templates', 'catalogue.yaml'), 'utf8')).toBe(LEGACY);
});

test('the catalogue page of a product with the previous template asks for the index and shows every declared kind', async () => {
  const composition = composePage(bootstrap, { template: 'catalogue' });
  expect(composition.findings).toEqual([]);
  expect(composition.operation).toContain('catalogueIndex');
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
  // A section the product already gave a query, or placed on the subject, is its own binding.
  const ownQuery = LEGACY.replace('    after: header\n', '    after: header\n    on: root\n    query: |\n      navigation { kinds { kind } }\n');
  expect(upgradeStockCatalogue('catalogue', ownQuery)).toBe(ownQuery);
  const onSubject = LEGACY.replace('    after: header\n', '    on: subject\n    after: header\n');
  expect(upgradeStockCatalogue('catalogue', onSubject)).toBe(onSubject);
  // A product that removed the section, and any other template, keeps its shape.
  const removed = LEGACY.replace('  - id: catalogue\n    component: catalogue\n    after: header\n', '');
  expect(upgradeStockCatalogue('catalogue', removed)).toBe(removed);
  expect(upgradeStockCatalogue('entity', LEGACY)).toBe(LEGACY);
});
