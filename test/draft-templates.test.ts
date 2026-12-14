/**
 * The templates `madarch init` offers (madarch-64o5.3): each one makes a product whose manifest stands in its
 * repository, and whose wiki reads `not-filled` until a person presses Fill; the template that declares no kinds makes
 * a product whose wiki reads `no-manifest`, naming the file. Nothing here fills anything.
 */
import { browserFetch } from './browser-session.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readKinds } from '../src/product/manifest/kinds.js';
import { seedStarterSet, starterPageKindNames } from '../src/knowledge/seed.js';
import { STARTER_TEMPLATES, templateMenuLines } from '../src/knowledge/starter-templates.js';
import { checkStarterTemplate } from '../scripts/template-check.js';
import { planManifestFill } from '../src/plugin/fill-declarations.js';
import { parsePluginLock } from '../src/plugin/lock.js';
import { isReleaseClosure } from '../src/plugin/snapshot.js';
import { createDraft } from '../src/product/draft.js';
import { startPreparedServer } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

const env = gitEnv(SAMPLE_IDENTITY);
let root = '';
let home = '';
let app = '';
const folders = new Map<string, string>();

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'madarch-templates-'));
  home = join(root, 'products');
  app = join(root, 'app');
  mkdirSync(app, { recursive: true });
  for (const template of STARTER_TEMPLATES) {
    const draft = createDraft({ home, name: template.id, template: template.id, gitEnv: env });
    if (draft.outcome !== 'created') throw new Error(`the ${template.id} product was not made: ${JSON.stringify(draft)}`);
    expect(draft.template).toBe(template.id);
    folders.set(template.id, draft.folder);
  }
});

afterAll(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('the templates madarch init offers', () => {
  test('the declared templates are data: one declared here and nowhere in the engine, is made, checked and listed', () => {
    // The list is data, not code: a template this test declares is created, checked and shown in the menu like the two
    // the starter data holds, and no engine file names it.
    const fixture = {
      id: 'fixture',
      title: { en: 'Fixture', ru: 'Стенд' },
      description: { en: 'A template this test declares.', ru: 'Шаблон, объявленный этим тестом.' },
      // A document names the file, the repository and the commit it stands in: a template declares the kinds its kinds name.
      kinds: ['document', 'code.repository', 'code.directory', 'code.file', 'code.commit'] as const,
    };
    const templates = [...STARTER_TEMPLATES, fixture];
    const home = join(root, 'fixture-home');
    const draft = createDraft({ home, name: 'fixture', template: fixture.id, templates, gitEnv: env });
    if (draft.outcome !== 'created') throw new Error(`the fixture product was not made: ${JSON.stringify(draft)}`);
    expect(draft.kinds).toBe(5);
    const read = readKinds(draft.folder);
    expect(read.present).toBe(true);
    if (read.present) {
      expect([...read.manifest.kinds.keys()]).toEqual(expect.arrayContaining(['document', 'code.file', 'code.repository', 'code.commit']));
      expect(read.manifest.findings).toEqual([]);
    }
    const checked = checkStarterTemplate(fixture);
    expect({ ok: checked.ok, problems: checked.problems }).toEqual({ ok: true, problems: [] });
    expect(checked.kinds).toEqual(expect.arrayContaining(['document', 'code.file', 'code.repository', 'code.commit']));
    const lines = templateMenuLines(templates);
    expect(lines).toHaveLength(STARTER_TEMPLATES.length + 1);
    expect(lines.at(-1)).toContain(`${templates.length}. Fixture —`);
    expect(STARTER_TEMPLATES.map((template) => template.id)).toEqual(['everything', 'none', 'extracted-glossary']);
  });

  test('a fresh extracted glossary plans usages under its own release lock', () => {
    const authored = folders.get('everything')!;
    const extracted = folders.get('extracted-glossary')!;
    const originals = readKinds(authored);
    const stand = readKinds(extracted);
    if (!originals.present || !stand.present) throw new Error('the starter has no catalogue');
    expect(originals.manifest.kinds.get('doc.term')?.key).toEqual(['identifier']);
    expect(originals.manifest.edges?.has('term.in-domain')).toBe(false);
    expect(originals.manifest.edges?.has('doc.term-usage')).toBe(false);
    expect(() => seedStarterSet(authored, 'extracted-glossary')).toThrow('requires a new product catalogue');
    expect(stand.manifest.kinds.get('doc.term')?.key).toEqual(['name']);
    expect(stand.manifest.edges?.get('doc.term-usage')?.capability).toBe('glossary');
    const plan = planManifestFill(stand.manifest, extracted, ['doc.term'], false, ['doc.term'], true);
    expect(plan.outputs.get('glossary')?.has('code.file')).toBe(true);
    const lock = parsePluginLock(readFileSync(join(extracted, 'madarch/plugins.lock'), 'utf8'));
    if (!lock.ok) throw new Error(lock.message);
    expect(isReleaseClosure(lock.entries.find(entry => entry.id === 'glossary')!.closure)).toBe(true);
  });

  test('document expectations name only document-source kinds in generated templates', () => {
    for (const template of STARTER_TEMPLATES) {
      const read = readKinds(folders.get(template.id)!);
      if (!read.present) continue;
      expect(read.manifest.findings.filter((finding) => finding.message.includes('documents.expect'))).toEqual([]);
      for (const entry of read.manifest.expect ?? []) {
        expect(read.manifest.kinds.get(entry.kind)?.source).toBe('document');
      }
    }
  });

  test('each template writes exactly its kinds, and nothing when it declares none', () => {
    for (const template of STARTER_TEMPLATES) {
      const folder = folders.get(template.id)!;
      const read = readKinds(folder);
      if (template.kinds === 'none') {
        expect({ template: template.id, present: read.present }).toEqual({ template: template.id, present: false });
        expect(existsSync(join(folder, 'madarch', 'catalog.yaml'))).toBe(false);
        // A product with no manifest still opens pages: the base templates are written for every starter (section 6).
        expect(existsSync(join(folder, 'templates', 'entity.yaml'))).toBe(true);
        continue;
      }
      expect({ template: template.id, present: read.present }).toEqual({ template: template.id, present: true });
      if (!read.present) continue;
      expect(read.manifest.findings).toEqual([]);
      const pages = [...read.manifest.kinds.values()].filter(kind => kind.templatePolicy !== 'none').map(kind => kind.name);
      expect(pages.sort()).toEqual([...starterPageKindNames(template)].sort());
    }
  });

  test('a product made from a template reads not-filled before any fill, and a scratch product reads no-manifest', async () => {
    const server = await startPreparedServer({ productHome: home, appFolder: app, port: 0, log: () => undefined, errorLog: () => undefined });
    try {
      for (const template of STARTER_TEMPLATES) {
        const answer = await browserFetch(`${server.url}/products/${encodeURIComponent(template.id)}/api/status`, { headers: { accept: 'application/json' } });
        expect(answer.status).toBe(200);
        const status = (await answer.json()) as { manifest?: string; manifestFile?: string; fill?: { state?: string } };
        const expected = template.kinds === 'none' ? 'no-manifest' : 'not-filled';
        expect({ template: template.id, manifest: status.manifest }).toEqual({ template: template.id, manifest: expected });
        expect(String(status.manifestFile)).toContain(join('madarch', 'catalog.yaml'));
        // The status only offers the fill: nothing has started one.
        expect(status.fill?.state).toBe('idle');
      }
    } finally {
      await server.stop();
    }
  }, 60_000);
});
