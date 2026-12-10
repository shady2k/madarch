/**
 * `madarch catalogue update` (ALX-3472; the review's second finding): a rule the engine's starter catalogue gained
 * reaches a product that already existed only through the product's own `madarch/catalog.yaml`, and the Problems page
 * runs the rules that file declares. This command writes exactly the starter rules the product does not declare: the
 * product's own rules stand as written, a rule it switched off stays switched off, and its kinds, edges and words are
 * left alone.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateProductCatalogue } from '../src/product/manifest.js';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';

const STARTER = CATALOG_FILES['catalog.yaml']!;
/** The starter catalogue as it stood before this change: the same file without the rule an agent's question needs. */
const OLD_STARTER = STARTER.split('\n').filter(line => !line.trimStart().startsWith('wiki.open-question:')).join('\n');

describe('updating a product catalogue', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'madarch-catalogue-update-'));
    mkdirSync(join(folder, 'madarch'), { recursive: true });
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  test('an existing product whose manifest lacks the rule gains it, and its own rules stay as written', () => {
    // A product made before the rule existed: its own rule, its own formatting, and no agent-question rule.
    const before = OLD_STARTER.replace("    large-file: { predicate: large-file, kind: large-file, sonar: code-smell, severity: minor, section: code, action: task, enabled: true, label: { en: \"Large file\", ru: \"Большой файл\" } }",
      "    large-file: { predicate: large-file, kind: large-file, sonar: code-smell, severity: critical, section: code, action: task, enabled: true, label: { en: \"Large file, as this product says it\", ru: \"Большой файл, как его называет продукт\" } }");
    writeFileSync(join(folder, 'madarch/catalog.yaml'), before);
    expect(before).not.toContain('wiki.open-question');

    const outcome = updateProductCatalogue({ productFolder: folder });
    expect(outcome.exit).toBe(0);
    expect(outcome.prints).toEqual(['madarch/catalog.yaml: declares wiki.open-question now']);

    const after = readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8');
    // The product's own rule is the product's: its severity and its words are not the starter's.
    expect(after).toContain('severity: critical');
    expect(after).toContain('Large file, as this product says it');
    expect(after).toContain('wiki.open-question');
    // The rule the listing needs is declared with the section and the kind the page reads it by.
    expect(after).toMatch(/wiki\.open-question: \{ predicate: wiki, kind: open-question, sonar: code-smell, severity: major, section: wiki, action: task/);

    // A second run has nothing to write and says so.
    const again = updateProductCatalogue({ productFolder: folder });
    expect(again).toMatchObject({ exit: 0, prints: ['madarch/catalog.yaml: every starter rule is declared; nothing changed'] });
    expect(readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8')).toBe(after);
  });

  test('a rule the product switched off is declared, so the update leaves it switched off', () => {
    const before = OLD_STARTER.replace(/^    wiki\.correction: .*$/m, '    wiki.correction: { predicate: wiki, kind: correction, sonar: bug, severity: major, section: wiki, action: task, enabled: false, label: { en: "Correction", ru: "Исправление" } }');
    writeFileSync(join(folder, 'madarch/catalog.yaml'), before);
    expect(before).toContain('enabled: false');
    updateProductCatalogue({ productFolder: folder });
    expect(readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8')).toContain('    wiki.correction: { predicate: wiki, kind: correction, sonar: bug, severity: major, section: wiki, action: task, enabled: false');
  });

  test('a product with no manifest is refused with its path, and nothing is written', () => {
    const outcome = updateProductCatalogue({ productFolder: folder });
    expect(outcome.exit).toBe(2);
    expect(outcome.errors[0]).toContain('madarch/catalog.yaml');
  });
});
