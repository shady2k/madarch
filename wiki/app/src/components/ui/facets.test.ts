import { expect, test } from 'bun:test';
import { facetForGroup, facetWord, type Facet } from './facets.js';

test('group roots and their descendants share the semantic facet', () => {
  expect(facetForGroup('architecture.decisions')).toBe('arch');
  expect(facetForGroup('data.storage')).toBe('code');
  expect(facetForGroup('delivery.history')).toBe('proc');
  expect(facetForGroup('requirements')).toBe('key');
  expect(facetForGroup('security')).toBe('attention');
  for (const group of ['demo.other', '', undefined, null]) {
    expect(facetForGroup(group)).toBeUndefined();
  }
});

test('facet labels use the corresponding locale keys', () => {
  const facets: readonly Facet[] = ['arch', 'code', 'proc', 'key', 'attention'];
  for (const facet of facets) {
    expect(facetWord(facet, (key) => key)).toBe(`knowledge.facets.${facet}`);
  }
});
