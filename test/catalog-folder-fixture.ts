/** Composite values exist only to exercise the shared validator in unit tests. */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';

export function starterManifestText(): string {
  const rawMetadata = CATALOG_FILES['catalog.yaml']!;
  const seededMetadata = parse(STARTER_FILES.find((file) => file.path === 'madarch/catalog.yaml')!.content);
  const metadataText = rawMetadata + '\n' + stringify({ plugins: seededMetadata.plugins }, { lineWidth: 0 });
  const metadata = parse(metadataText);
  const kinds: string[] = [];
  for (const file of [...STARTER_FILES].sort((a, b) => Number(b.path.endsWith('/code.entry-point.yaml')) - Number(a.path.endsWith('/code.entry-point.yaml')))) {
    if (!file.path.startsWith('madarch/kinds/') || !file.path.endsWith('.yaml')) continue;
    const segments = file.path.slice('madarch/kinds/'.length).split('/');
    const name = segments.pop()!.slice(0, -5);
    const joined = segments.join('.');
    const group = metadata.groups[segments[1]!]?.parent === segments[0] ? segments[1] : joined;
    kinds.push(`  ${name}:\n    group: ${group}\n${file.content.trimEnd().split('\n').map((line) => '    ' + line).join('\n')}`);
  }
  return metadataText + '\nkinds:\n' + kinds.join('\n') + '\n';
}

/**
 * The registry entry a fixture's own kinds need. A catalogue refuses a kind whose concept id begins with a prefix its
 * registry does not declare (ALX-3995), and a fixture's kinds are concepts the fixture defines, so the fixture
 * declares its own prefix rather than borrowing one that means another vocabulary's concepts.
 */
export function fixturePrefix(prefix: string): { meaning: string; authority: 'local' } {
  return { meaning: `The kinds a test fixture adds under "${prefix}", standing for concepts a product defines itself rather than concepts a standard defines.`, authority: 'local' };
}

/**
 * Declare the prefixes a fixture's own kinds use in the product folder's catalogue, the way a product declares the
 * prefixes of the concepts it adds. The entry lands first in the registry, so the authored text keeps every byte it had.
 */
export function declareFolderPrefixes(folder: string, prefixes: readonly string[]): void {
  const path = join(folder, 'madarch/catalog.yaml');
  const text = readFileSync(path, 'utf8');
  const anchor = '\n  concept-prefixes:\n';
  const at = text.indexOf(anchor);
  if (at < 0) throw new Error(`${path}:1: the product's catalogue declares no "concept-prefixes" registry to add a fixture prefix to`);
  const entries = prefixes.map(prefix => `    ${prefix}:\n      meaning: ${JSON.stringify(fixturePrefix(prefix).meaning)}\n      authority: local\n`).join('');
  writeFileSync(path, text.slice(0, at + anchor.length) + entries + text.slice(at + anchor.length));
}

/** Write a composite unit fixture using the product's real folder layout. */
export function writeFolderManifest(folder: string, text: string): void {
  const { kinds = {}, ...metadata } = parse(text);
  rmSync(join(folder, 'madarch/kinds'), { recursive: true, force: true });
  if (Object.values(kinds).some((raw) => (raw as Record<string, unknown>).group === undefined)) {
    metadata.groups = { ...metadata.groups, fixture: { en: 'Fixture', ru: 'Пример' }, 'fixture.fixture': { en: 'Fixture', ru: 'Пример', parent: 'fixture' } };
  }
  writeFileSync(join(folder, 'madarch/catalog.yaml'), stringify(metadata, { lineWidth: 0 }));
  for (const [name, raw] of Object.entries(kinds)) {
    const { group = 'fixture.fixture', ...body } = raw as Record<string, unknown>;
    const subgroup = String(group);
    const parent = metadata.groups?.[subgroup]?.parent ?? 'fixture';
    const segments = subgroup.includes('.') ? subgroup.split('.') : [parent, subgroup];
    const path = join(folder, 'madarch/kinds', ...segments, name + '.yaml');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, stringify(body, { lineWidth: 0 }));
  }
}

/** Read raw declarations together for fixture edits, without changing their disk layout. */
export function readFolderManifestText(folder: string): string {
  const metadata = parse(readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8'));
  const kinds: Record<string, unknown> = {};
  const root = join(folder, 'madarch/kinds');
  for (const relative of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!relative.endsWith('.yaml')) continue;
    const segments = relative.split('/');
    const name = segments.pop()!.slice(0, -5);
    const group = metadata.groups?.[segments[1]!]?.parent === segments[0] ? segments[1] : segments.join('.');
    kinds[name] = { ...parse(readFileSync(join(root, relative), 'utf8')), group };
  }
  return stringify({ ...metadata, kinds }, { lineWidth: 0 });
}
