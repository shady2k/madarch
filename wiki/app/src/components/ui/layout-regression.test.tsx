import { test, expect } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { InlineGroup, Stack } from './typography.js';

test('layout preserves internal padding and wrapped inline spacing', () => {
  const stack = renderToStaticMarkup(<Stack padding={{ bottom: 3 }} row align="center" />);
  expect(stack).toContain('pb-3');
  expect(stack).toContain('items-center');
  expect(stack).not.toContain('mb-3');
  const group = renderToStaticMarkup(<InlineGroup flush gapX={3} />);
  expect(group).toContain('gap-y-2');
  expect(group).toContain('gap-x-3');
  expect(group).not.toContain('mb-2');
});
