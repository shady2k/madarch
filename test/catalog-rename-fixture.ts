/**
 * The rename of ALX-3995 (`practice.*` → `local.*`) as a fixture: a product of a real template, a way back to the
 * catalogue it had before the rename and a way forward again, so a test reads the same product on both sides of it.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateProductManifests, type ValidatedManifests } from '../src/graph/manifest-publication.js';
import { createDraft } from '../src/product/draft.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

export const NEW = 'local.';
export const OLD = 'practice.';
export const NEW_KEY = 'local';
export const OLD_KEY = 'practice';

/** The registry entry the rename moved, as the catalogue writes it: the meaning line names it uniquely. */
const REGISTRY_LOCAL = '    local:\n      meaning: "Concepts the product\'s own catalogue declares';
const REGISTRY_OLD = '    practice:\n      meaning: "Concepts the product\'s own catalogue declares';

export function validated(folder: string): ValidatedManifests {
  const read = validateProductManifests(folder);
  if (!read.ok) throw new Error(read.findings.map(one => `${one.file}:${one.line}: ${one.message}`).join('\n'));
  if (read.value === undefined) throw new Error(`${folder}:1: no manifest`);
  return read.value;
}

/** A product of a template: its catalogue, its templates and the commit its manifest opinions read. */
export function seeded(home: string, template: 'everything' | 'extracted-glossary' = 'everything'): string {
  const draft = createDraft({ home, name: 'concept-rename', template, gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (draft.outcome !== 'created') throw new Error(`the fixture product was not made: ${String(draft.outcome)}`);
  return draft.folder;
}

function filesBelow(folder: string): string[] {
  const found: string[] = [];
  const visit = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '.git') visit(file);
      } else if (entry.isFile()) found.push(file);
    }
  };
  visit(folder);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Rewrite a seeded product back to the state it had before the rename: every `id:` keeps its name and takes the
 * `practice` prefix, and the product's own registry entry is renamed with them. Nothing else in a file is touched.
 */
export function toBeforeRename(folder: string): void {
  let ids = 0;
  let registries = 0;
  for (const file of filesBelow(folder)) {
    const text = readFileSync(file, 'utf8');
    const declarations = text.split('\n').map((line) => {
      if (!line.startsWith(`id: ${NEW}`)) return line;
      ids += 1;
      return `id: ${OLD}${line.slice(`id: ${NEW}`.length)}`;
    }).join('\n');
    const registry = declarations.includes(REGISTRY_LOCAL) ? declarations.replace(REGISTRY_LOCAL, REGISTRY_OLD) : declarations;
    if (registry.includes(REGISTRY_OLD)) registries += 1;
    if (registry !== text) writeFileSync(file, registry);
  }
  if (ids === 0 || registries !== 1) throw new Error(`${folder}:1: the fixture rewrote ${String(ids)} ids and ${String(registries)} registries`);
}

/** Rewrite a product back to the state it has after the rename: the id of every kind and the product's own registry. */
export function toAfterRename(folder: string): void {
  let ids = 0;
  let registries = 0;
  for (const file of filesBelow(folder)) {
    const text = readFileSync(file, 'utf8');
    const declarations = text.split('\n').map((line) => {
      if (!line.startsWith(`id: ${OLD}`)) return line;
      ids += 1;
      return `id: ${NEW}${line.slice(`id: ${OLD}`.length)}`;
    }).join('\n');
    const registry = declarations.includes(REGISTRY_OLD) ? declarations.replace(REGISTRY_OLD, REGISTRY_LOCAL) : declarations;
    if (registry.includes(REGISTRY_LOCAL)) registries += 1;
    if (registry !== text) writeFileSync(file, registry);
  }
  if (ids === 0 || registries !== 1) throw new Error(`${folder}:1: the fixture restored ${String(ids)} ids and ${String(registries)} registries`);
}
