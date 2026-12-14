import { expect, test } from 'bun:test';
import { parse } from 'yaml';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';

test('conversation planning and requirement kinds declare person origin', () => {
  const missing: string[] = [];
  let checked = 0;
  for (const [path, contents] of Object.entries(CATALOG_FILES)) {
    if (!path.startsWith('work/planning/') && !path.startsWith('requirements/')) continue;
    const kind = parse(contents) as { acquisition?: string[]; origin?: string };
    if (kind.acquisition?.includes('conversation')) {
      checked++;
      if (kind.origin !== 'person') missing.push(path);
    }
  }
  expect(checked).toBeGreaterThan(0);
  expect(missing.sort()).toEqual([]);
});
