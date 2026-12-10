/**
 * The stand's rebuild regulation (ALX-3148, item 5): a rebuild is the binary and the product's starter set together, and
 * the guide says so in the product's own documents — the plugins, their lock and the demo product's templates, and that a
 * swapped binary over an older product is not a rebuild.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const guide = readFileSync(join(root, 'docs/guides/rebuild-a-stand.md'), 'utf8');
const readme = readFileSync(join(root, 'README.md'), 'utf8');

describe('a stand is rebuilt whole', () => {
  test('the guide names the plugins, their lock and the demo product\'s templates as what a rebuild syncs', () => {
    expect(guide).toContain('plugins/*');
    expect(guide).toContain('madarch/plugins.lock');
    expect(guide).toContain('catalog/templates/');
    expect(guide).toContain('catalog/templates/pages/');
  });

  test('the guide says a swapped binary over an untouched product is no rebuild, and names the refusal it earns', () => {
    expect(guide).toContain('is not a rebuild');
    expect(guide).toContain('needs-approval');
  });

  test('the readme lists the guide beside the other product guides', () => {
    expect(readme).toContain('docs/guides/rebuild-a-stand.md');
  });
});
