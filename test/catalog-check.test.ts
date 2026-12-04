import { starterManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
/**
 * The catalog check of the starter set (decision 0033, items 8 to 10): `bun run check:catalog` checks the
 * entity catalog `madarch init` writes, and refuses a kind that leaves a field out, a subgroup above its
 * bound, two kinds of one concept id, a value the catalog marks as an attribute declared as a kind, and an
 * area, a subgroup or an origin mark the manifest does not declare. Every refusal names the file, the line
 * and the kind. A kind the catalog marks with the template policy `none` is catalogue data only: the wiki
 * shows no page for it. Fixtures only: the starter set written into a temporary product.
 *
 * The product's page templates are read by the same command (ALX-2784, PR B): a template's own refusals, its
 * inheritance's, a query that asks only `__typename`, a second facts grid one after the other, and a template that
 * replaces the page's standard diagram with a component of its own. Those cases are read on a fixture of their own,
 * because the starter set's database templates are the pages A and C are rebuilding.
 *
 * The manifest variants are read in process, through the reader the command calls (ALX-2806, finding 1): the file pays
 * for two CLI runs — the starter set's green one and one red product folder whose `.yml` and nested templates it must
 * find — and every other case is a fast check of the same reader.
 */
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { checkCatalog, temporaryStarterProduct } from '../scripts/check-catalog.js';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { CATALOG_KINDS } from '../src/knowledge/catalog-starter.js';
import { readTemplate, type TemplateFile } from '../src/page-contract/template.js';
import type { TemplateFinding } from '../src/page-contract/validate.js';
import { templateContractFindings } from '../scripts/check/templates/contract.js';
import { parse, stringify } from 'yaml';

const SCRIPT = join(import.meta.dir, '..', 'scripts', 'check-catalog.ts');
const MANIFEST = starterManifestText();

const made: string[] = [];
afterAll(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A product folder holding the starter set, its manifest written as `manifest` says. */
function product(manifest?: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-catalog-check-'));
  made.push(folder);
  for (const file of STARTER_FILES) {
    const path = join(folder, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content);
  }
  if (manifest !== undefined) {
    writeFolderManifest(folder, manifest);
  }
  return folder;
}

interface Run {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/** `bun scripts/check-catalog.ts --folder <folder>`, as a person runs it. */
function run(folder?: string): Run {
  const command = folder === undefined ? ['bun', SCRIPT] : ['bun', SCRIPT, '--folder', folder];
  const done = Bun.spawnSync(command, { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' });
  return { code: done.exitCode, out: done.stdout.toString(), err: done.stderr.toString() };
}

/**
 * The product's templates replaced by a fixture of the check's own: the starter set's page templates are the pages A and C
 * are rebuilding (ALX-2787, ALX-2789), so the template rules are read on files this test writes and nothing else.
 */
function withTemplates(folder: string, templates: Readonly<Record<string, string>>): string {
  const directory = join(folder, 'templates');
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  for (const [name, text] of Object.entries(templates)) {
    // A name that states its extension and folder keeps both (`extra.yml`, `sub/chart.yaml`); a bare name is a `.yaml` file.
    const path = join(directory, name.endsWith('.yaml') || name.endsWith('.yml') ? name : `${name}.yaml`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return folder;
}

/** The findings a product folder owes, read in process as the command reads them (ALX-2806, finding 1). */
function findingsOf(folder: string): string[] {
  const read = readKinds(folder);
  if (!read.present) return [`${join(folder, 'madarch', 'catalog.yaml')}:1: the product holds no kinds manifest`];
  return read.manifest.findings.map((finding) => `${finding.file}:${String(finding.line)}: ${finding.message}`);
}

/** The words of a product folder's findings, without the file and line each states. */
function messagesOf(folder: string): string[] {
  return findingsOf(folder).map((one) => one.slice(one.indexOf(': ') + 2));
}

/**
 * The starter manifest reduced to the kinds, groups and edges the cases below ask about (ALX-2806, finding 1): the rules
 * are the same and the read costs the manifest's metadata, not the five hundred kinds the starter set holds. The green
 * case above is the starter set itself, end to end.
 */
const SMALL: string = (() => {
  const full = parse(MANIFEST) as Record<string, any>;
  const kept = ['code.service', 'code.file', 'firewall-rule'];
  return stringify({
    ...full,
    kinds: Object.fromEntries(kept.map((name) => [name, full.kinds[name]])),
    edges: (full.edges as { name: string }[]).filter((edge) => ['domain.covers'].includes(edge.name)),
    documents: undefined,
    plugins: undefined,
  }, { lineWidth: 0 });
})();

/** The base page of the fixture: a header, the standard diagram and one facts grid. */
const ENTITY_TEMPLATE = `template: entity
sections:
  - id: header
    component: header
    query: |
      id
  - id: diagram
    component: diagram
    query: |
      id
    params:
      depth: 1
  - id: facts
    component: facts
    title: { en: Details, ru: Сведения }
    query: |
      name
    params:
      rows:
        - { label: { en: Name, ru: Название }, path: name }
`;

/** The rows a fixture's own facts section reads. */
const FACTS_PARAMS = `    params:\n      rows:\n        - { label: { en: Tables, ru: Таблиц }, path: tables }\n`;

/** The line `field:` of a kind's declaration replaced, added or dropped. */
function editField(manifest: string, kind: string, field: string, value: string | null): string {
  const lines = manifest.split('\n');
  const start = lines.indexOf(`  ${kind}:`);
  if (start < 0) throw new Error(`the starter set declares no kind ${kind}`);
  let end = start + 1;
  while (end < lines.length && lines[end]!.startsWith('    ')) end += 1;
  const held = lines.slice(start + 1, end);
  const at = held.findIndex((line) => line.trimStart().startsWith(`${field}:`));
  const written = value === null ? held.filter((_line, index) => index !== at) : at < 0 ? [...held, `    ${field}: ${value}`] : held.map((line, index) => (index === at ? `    ${field}: ${value}` : line));
  return [...lines.slice(0, start + 1), ...written, ...lines.slice(end)].join('\n');
}

/** One catalogue-only kind appended to the `kinds:` section of the manifest, after the kinds it holds. */
function appended(manifest: string, kind: string, row: { id: string; group: string; acquisition: string }): string {
  const lines = manifest.split('\n');
  const start = lines.indexOf('kinds:');
  let end = start + 1;
  while (end < lines.length && (lines[end] === '' || lines[end]!.startsWith('  '))) end += 1;
  return [
    ...lines.slice(0, end),
    `  ${kind}:`,
    `    id: ${row.id}`,
    `    group: ${row.group}`,
    '    purpose: understand',
    '    definition: "A kind the check is asked about."',
    '    sources: ["https://example.test/kind"]',
    `    acquisition: ${row.acquisition}`,
    '    relation-constraints: { out: [], in: [] }',
    '    template-policy: none',
    '    labels:',
    '      en: { one: Probe, many: Probes }',
    '      ru: { one: Проба, many: Пробы }',
    '    description:',
    '      en: A kind the check is asked about.',
    '      ru: Вид, о котором спрашивают проверку.',
    ...lines.slice(end),
  ].join('\n');
}

/** One edge kind's `labels` block removed, leaving the edge without words. */
function edgeWithoutLabels(manifest: string, edge: string): string {
  const fixture = parse(manifest);
  const declaration = fixture.edges.find((row: { name: string }) => row.name === edge);
  if (!declaration) throw new Error(`the starter set declares no edge ${edge}`);
  delete declaration.labels;
  return stringify(fixture, { lineWidth: 0 });
}

describe('the catalog check over the starter set', () => {
  test('the starter set `madarch init` writes passes, and the run names the counts it read', () => {
    // The command's own end-to-end case (ALX-2806, finding 1): its exit, its counts and the file it read. The manifest
    // variants below read the same parser in process, so the file pays for one CLI run and not a dozen.
    const done = run();
    expect(done.err).toBe('');
    expect(done.code).toBe(0);
    expect(done.out).toContain(`catalog: 28 areas, 106 subgroups, ${CATALOG_KINDS.length} kinds (${CATALOG_KINDS.filter((kind) => kind.policy !== 'none').length} with a page of their own or a member's row)`);
    expect(done.out).toContain('catalog: 5 edges waiting for a page kind');
    for (const name of ['architecture.serves-domain', 'data-catalog.contains', 'organization.contains', 'software-system.contains', 'token-group.contains']) {
      expect(done.out).toContain(`edge "${name}": waiting for a page kind`);
    }
    expect(done.out).toContain(join('madarch', 'catalog.yaml'));
  }, 30_000);

  test('a kind that leaves a field out is refused, naming the file, the line and the kind', () => {
    const folder = product(editField(SMALL, 'code.service', 'definition', null));
    expect(findingsOf(folder).some((one) => one.startsWith(`${join(folder, 'madarch/kinds/code/structure/code.service.yaml')}:1: kind "code.service": "definition" is one sentence saying what the kind is`))).toBe(true);
    // One defect is one problem: the kind's refused row is the finding, and the mapping's row for it is not echoed.
    const read = readKinds(folder);
    expect(read.present).toBe(true);
    const manifest = read.present ? read.manifest : undefined;
    expect(manifest?.catalog?.findings.map((finding) => finding.message)).toEqual(['kind "code.service": "definition" is one sentence saying what the kind is, got undefined']);
    // The kind is left out of the catalog and of the wiki's record templates, and the rest of the catalog stands.
    expect(manifest?.catalog?.kinds.has('code.service')).toBe(false);
    expect(manifest?.kinds.has('code.service')).toBe(false);
    expect(manifest?.catalog?.kinds.has('code.file')).toBe(true);
  });

  test('an edge kind without both languages of words is refused, naming the file, the line and the edge', () => {
    const found = findingsOf(product(edgeWithoutLabels(SMALL, 'domain.covers')));
    const refused = found.find((one) => one.includes('edge "domain.covers"'));
    expect(refused).toContain('"labels" names the words the edge reads as at each end');
    expect(refused).toMatch(/madarch\/catalog\.yaml:\d+: edge "domain\.covers"/u);
  });

  test('a subgroup above its bound is refused, naming the subgroup and the kinds it holds', () => {
    let overflow = SMALL;
    for (let at = 0; at < 13; at += 1) {
      overflow = appended(overflow, `tests.overflow${String(at)}`, { id: `practice.overflow-${String(at)}`, group: 'infrastructure.orchestration', acquisition: '["conversation", "not-implemented"]' });
    }
    const message = findingsOf(product(overflow)).find((one) => one.includes('subgroup "infrastructure.orchestration": 13 kinds ('));
    expect(message).toContain(', above the bound of 12 a subgroup holds ("catalog: subgroup-kind-bound")');
  });

  test('two kinds for one concept id are refused, naming both kinds', () => {
    const twice = appended(SMALL, 'tests.duplicate', { id: 'c4.container', group: 'code.schema', acquisition: '["conversation", "not-implemented"]' });
    const refused = findingsOf(product(twice)).filter((one) => one.includes('the concept id "c4.container"'));
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.some((one) => one.includes('"code.service"') && one.includes('"tests.duplicate"'))).toBe(true);
  });

  test('a value the catalog marks as an attribute, declared as a kind, is refused', () => {
    const attribute = appended(SMALL, 'tests.attribute', { id: 'version', group: 'code.schema', acquisition: '["conversation", "not-implemented"]' });
    expect(messagesOf(product(attribute))).toContain('kind "tests.attribute": "version" is a value the catalog marks as an attribute ("catalog.attributes"), not a kind');
  });

  test('an unknown origin mark is refused, naming the marks the catalog declares', () => {
    const telepathy = appended(SMALL, 'tests.acquisition', { id: 'practice.acquired-by-telepathy', group: 'code.schema', acquisition: '["telepathy"]' });
    expect(messagesOf(product(telepathy))).toContain('kind "tests.acquisition": "acquisition" holds "telepathy", which is not an acquisition of this catalog: "extractor <id>" or one of document, conversation, agent-from-graph, live-system, not-implemented');
  });

  test('an unknown subgroup is refused, naming the kind and the groups the manifest declares', () => {
    expect(messagesOf(product(editField(SMALL, 'code.service', 'group', 'nowhere.at-all')))).toContain('kind "code.service": "group" names the subgroup of the catalog the kind belongs to, and "groups" declares no "nowhere.at-all"');
  });

  test('an unknown area is refused, naming the subgroup\'s missing parent and the kinds it holds', () => {
    const broken = parse(SMALL) as Record<string, any>;
    broken.groups['infrastructure.network'].parent = 'nowhere';
    const manifest = stringify(broken);
    expect(manifest).not.toBe(SMALL);
    const found = findingsOf(product(manifest));
    expect(found.some((one) => one.includes('group "infrastructure.network": "parent" names a group of "groups"'))).toBe(true);
    // One defect is one problem: the group's refused parent is the finding, and the kinds in it do not repeat it.
    expect(found.filter((one) => one.includes('kind "') && one.includes('infrastructure.network'))).toEqual([]);
  });

  test('a kind the catalog marks with the template policy none is catalogue data only: the wiki shows no page for it', () => {
    const read = readKinds(product(SMALL));
    expect(read.present).toBe(true);
    const manifest = read.present ? read.manifest : undefined;
    // The policy's own answer: the kind is in the catalog and no page.
    expect(manifest?.catalog?.kinds.get('firewall-rule')).toMatchObject({ templatePolicy: 'none', subgroup: 'infrastructure.network', area: 'infrastructure' });
    expect(manifest?.kinds.has('firewall-rule')).toBe(false);
    expect(manifest?.kinds.has('code.service')).toBe(true);
  });
});

describe('the page templates the catalog check reads', () => {
  /**
   * The rules read a product's templates as files, so a case states them as files: the reader and the resolver are the
   * ones a served page uses, and the two rules the gate adds are pure functions over what they answer.
   */
  function contracts(templates: Readonly<Record<string, string>>): { findings: TemplateFinding[]; files: TemplateFile[] } {
    const files: TemplateFile[] = [];
    const own: TemplateFinding[] = [];
    for (const [name, text] of Object.entries(templates)) {
      const read = readTemplate(text, { name, file: join('templates', `${name}.yaml`) });
      own.push(...read.findings);
      if (read.template !== undefined) files.push(read.template);
    }
    return { findings: templateContractFindings(files, own), files };
  }

  /** One finding's line in the shape a reader of the command sees: the file, the line and the words. */
  const lines = (findings: readonly TemplateFinding[]): string[] => findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`);

  test('the fixture page passes: a header, the standard diagram and one facts grid', () => {
    expect(contracts({ entity: ENTITY_TEMPLATE }).findings).toEqual([]);
  });

  test('a template that replaces the page\'s diagram with another component is refused, and one that keeps the diagram passes', () => {
    const replaced = contracts({
      entity: ENTITY_TEMPLATE,
      'code-database': `template: code-database\nextends: entity\nrecords: [code.database]\nsections:\n  - id: diagram\n    replace: true\n    component: details\n    title: { en: Schema, ru: Схема }\n    query: |\n      name\n    params:\n      path: .`,
      'code-table': `template: code-table\nextends: entity\nrecords: [code.table]\nsections:\n  - id: diagram\n    replace: true\n    component: diagram\n    title: { en: Related tables, ru: Связанные таблицы }\n    query: |\n      id\n    params:\n      depth: 1`,
    });
    expect(lines(replaced.findings)).toEqual([
      `${join('templates', 'code-database.yaml')}:5: the section "diagram" replaces the page's diagram with the "details" component: a page's picture is its diagram section, drawn by a registered renderer, and a template states its own picture in the section it inherits rather than replacing it with a component of its own`,
    ]);
  });

  test('the rule reads the section a template replaces, so another section id does not slip past it', () => {
    // The page's diagram is called "picture" here: what the rule reads is the component the section inherits.
    const stated = contracts({
      entity: ENTITY_TEMPLATE.replace('  - id: diagram', '  - id: picture'),
      'code-database': `template: code-database\nextends: entity\nrecords: [code.database]\nsections:\n  - id: picture\n    replace: true\n    component: details\n    title: { en: Schema, ru: Схема }\n    query: |\n      name\n    params:\n      path: .`,
    });
    expect(lines(stated.findings)).toHaveLength(1);
    expect(lines(stated.findings)[0]).toContain('the section "picture" replaces the page\'s diagram with the "details" component');
  });

  test('a query that asks only __typename is refused, and an alias or an inline fragment asks the same thing', () => {
    const section = (id: string, query: string) => `  - id: ${id}\n    component: facts\n    title: { en: ${id}, ru: ${id} }\n    query: |\n${query.split('\n').map((line) => `      ${line}`).join('\n')}\n${FACTS_PARAMS}`;
    const done = contracts({
      entity: ENTITY_TEMPLATE,
      'code-database': `template: code-database\nextends: entity\nrecords: [code.database]\nsections:\n${[
        section('plain', '__typename'),
        section('aliased', 'type: __typename'),
        section('fragment', '... on KindCodeTable { __typename }'),
        section('anon', '... { only: __typename }'),
        section('answered', '__typename\n      tables'),
      ].join('\n')}`,
    });
    const refused = done.findings.filter((one) => one.message.includes('asks only __typename'));
    expect(refused.map((one) => /the query of "([^"]+)"/.exec(one.message)?.[1])).toEqual(['plain', 'aliased', 'fragment', 'anon']);
  });

  test('two facts grids one after the other are refused, and a title does not lift the rule (ALX-2806, finding 2)', () => {
    const done = contracts({
      entity: ENTITY_TEMPLATE,
      'code-database': `template: code-database\nextends: entity\nrecords: [code.database]\nsections:\n  - id: indexCount\n    component: facts\n    after: facts\n    query: |\n      tables\n${FACTS_PARAMS}  - id: count\n    component: facts\n    after: indexCount\n    title: { en: Files, ru: Файлы }\n    query: |\n      tables\n${FACTS_PARAMS}`,
    });
    const found = lines(done.findings);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain(`${join('templates', 'code-database.yaml')}:5: the sections "facts" and "indexCount" both draw the facts component and stand one after the other`);
    expect(found[1]).toContain(':13: the sections "indexCount" and "count" both draw the facts component and stand one after the other');
    // A substantive section of the page's own between the two grids is what a page that needs both states.
    const separated = contracts({
      entity: ENTITY_TEMPLATE,
      'code-database': `template: code-database\nextends: entity\nrecords: [code.database]\nsections:\n  - id: charts\n    component: bars\n    after: facts\n    query: |\n      tables\n    params:\n      path: .\n  - id: count\n    component: facts\n    after: charts\n    title: { en: Files, ru: Файлы }\n    query: |\n      tables\n${FACTS_PARAMS}  - id: gallery\n    component: bars\n    after: count\n    query: |\n      tables\n    params:\n      path: .\n  - id: history\n    component: facts\n    after: gallery\n    title: { en: Over the whole history, ru: Всего за историю }\n    query: |\n      tables\n${FACTS_PARAMS}`,
    });
    expect(lines(separated.findings)).toEqual([]);
  });

  test('the grid rule reads the page after inheritance, so a template that adds a facts section beside an inherited one is caught', () => {
    const base = ENTITY_TEMPLATE + `  - id: count\n    component: facts\n    after: facts\n    query: |\n      tables\n${FACTS_PARAMS}`;
    const done = contracts({ entity: base, 'code-database': 'template: code-database\nextends: entity\nrecords: [code.database]\n' });
    expect(lines(done.findings)).toHaveLength(1);
    expect(lines(done.findings)[0]).toContain(`${join('templates', 'entity.yaml')}:21: the sections "facts" and "count" both draw the facts component`);
  });

  test('a section the page puts behind a press states the words of its press', () => {
    const done = contracts({
      entity: ENTITY_TEMPLATE,
      'code-database': `template: code-database\nextends: entity\nrecords: [code.database]\nsections:\n  - id: details\n    component: details\n    collapsed: true\n    query: |\n      details { name }\n    params:\n      path: details\n  - id: outgoing\n    component: relations\n    collapsed: true\n    title: { en: Leads to, ru: Ведёт к }\n    query: |\n      outgoing { edges { node { label } } }\n    params:\n      path: outgoing`,
    });
    const found = lines(done.findings);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('the section "details" stands behind a press and states no title');
  });

  test('the command finds every template a product publishes — a .yml file and a nested one too — and names the file it refuses', () => {
    // The one red end-to-end case (ALX-2806, findings 1 and 3): the command's own discovery, its exit and its line text.
    const folder = withTemplates(product(SMALL), {
      entity: ENTITY_TEMPLATE,
      'extra.yml': `template: extra\nsections:\n  - id: facts\n    component: facts\n    title: { en: Facts, ru: Факты }\n    query: |\n      __typename\n${FACTS_PARAMS}`,
      'sub/chart.yaml': `template: sub/chart\nsections:\n  - id: facts\n    component: facts\n    title: { en: Facts, ru: Факты }\n    query: |\n      __typename\n${FACTS_PARAMS}`,
    });
    const done = run(folder);
    expect(done.code).toBe(1);
    expect(done.err).toMatch(new RegExp(`${join(folder, 'templates', 'extra.yml').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\d+: the query of "facts" asks only __typename`, 'u'));
    expect(done.err).toMatch(new RegExp(`${join(folder, 'templates', 'sub', 'chart.yaml').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\d+: the query of "facts" asks only __typename`, 'u'));
    // A clean product passes, read in process: the same resolver the page uses.
    expect(contracts({ entity: ENTITY_TEMPLATE }).findings).toEqual([]);
  }, 30_000);

  test('a red run over a temporary product is cleaned up, and a product the starter set cannot write leaves no folder', () => {
    // The red invocation's own product: a folder the command refuses, and the folder it ran in (ALX-2806, finding 8).
    const folder = mkdtempSync(join(tmpdir(), 'madarch-catalog-check-'));
    mkdirSync(join(folder, 'madarch'), { recursive: true });
    writeFileSync(join(folder, 'madarch', 'catalog.yaml'), 'language: en\n');
    expect(checkCatalog(folder, { temporary: true })).toBe(1);
    expect(existsSync(folder)).toBe(false);
    // A starter product that cannot be written removes the folder it began.
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith('madarch-catalog-'));
    expect(() => temporaryStarterProduct(() => { throw new Error('the disk is full'); })).toThrow('the disk is full');
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith('madarch-catalog-'))).toEqual(before);
  });
});
