/** An extracted glossary declaration, distinct from the starter's person-authored terms. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';

export function useExtractedGlossary(folder: string): void {
  const path = join(folder, 'madarch', 'kinds', 'requirements', 'statement', 'doc.term.yaml');
  const manifest = parseDocument(readFileSync(path, 'utf8'));
  manifest.setIn(['source'], 'document');
  manifest.setIn(['origin'], 'person');
  manifest.setIn(['terms'], ['**/glossary*.md']);
  manifest.setIn(['semantics'], 'term');
  manifest.setIn(['key'], ['name']);
  manifest.delete('key-edges');
  manifest.delete('derives-from');
  manifest.setIn(['title'], 'name');
  manifest.setIn(['fields'], [
    { name: 'name', type: 'text', binding: 'glossary@1.name' },
    { name: 'definition', type: 'text', binding: 'glossary@1.definition' },
    { name: 'synonyms', type: 'json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } }, nullable: true, binding: 'glossary@1.synonyms' },
    { name: 'code', type: 'json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } }, nullable: true, binding: 'glossary@1.code' },
  ]);
  writeFileSync(path, manifest.toString());

  const cataloguePath = join(folder, 'madarch/catalog.yaml');
  const catalogue = parseDocument(readFileSync(cataloguePath, 'utf8'));
  if (!catalogue.has('edges')) catalogue.set('edges', []);
  const edges = catalogue.toJS().edges as { name: string }[];
  const authoredSubject = edges.findIndex(edge => edge.name === 'term.in-domain');
  if (authoredSubject >= 0) catalogue.deleteIn(['edges', authoredSubject]);
  catalogue.addIn(['edges'], {
    name: 'doc.term-usage', from: ['doc.term'], to: ['code.file'], repeats: true, discriminator: 'line_start',
    capability: 'glossary', cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }, labels: {
      en: { out: 'used in', in: 'uses term' },
      ru: { out: 'употреблён в', in: 'использует термин' },
    },
  });
  writeFileSync(cataloguePath, catalogue.toString());
}
