import { expect, test } from 'bun:test';
import { ENGINE_RETRIES, readBounds, retriesToSend } from './prepare-bounds.js';

test('an empty form is the engine\'s own bounds', () => {
  expect(readBounds({ tokenCap: '', retries: '' })).toEqual({ tokenCap: null, retries: null, invalid: null });
  expect(readBounds({ tokenCap: '  ', retries: '\t' })).toEqual({ tokenCap: null, retries: null, invalid: null });
  expect(retriesToSend(null)).toBeUndefined();
});

test('the numbers a person types are read as they stand', () => {
  expect(readBounds({ tokenCap: '300000', retries: '0' })).toEqual({ tokenCap: 300_000, retries: 0, invalid: null });
  expect(readBounds({ tokenCap: ' 600000 ', retries: '3' })).toEqual({ tokenCap: 600_000, retries: 3, invalid: null });
  // The engine's own number is no bound to send: a press that names it sends no `retries`.
  expect(retriesToSend(ENGINE_RETRIES)).toBeUndefined();
  expect(retriesToSend(0)).toBe(0);
});

test('a limit below one is no limit the engine takes', () => {
  for (const tokenCap of ['0', '00', '-1', '1.5', '3e5', 'many', '']) {
    const read = readBounds({ tokenCap, retries: '1' });
    if (tokenCap === '') {
      expect(read).toEqual({ tokenCap: null, retries: 1, invalid: null });
    } else {
      expect(read).toEqual({ tokenCap: null, retries: null, invalid: 'tokenCap' });
    }
  }
});

test('the retries are a whole number of 0 or more', () => {
  for (const retries of ['-1', '2.5', 'two', '1e2']) {
    expect(readBounds({ tokenCap: '', retries })).toEqual({ tokenCap: null, retries: null, invalid: 'retries' });
  }
});
