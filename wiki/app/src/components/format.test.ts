/** The formatting helpers a page uses to write a value for a reader (madarch-64o5.83). */
import { expect, test } from 'bun:test';
import { durationWords, formatCompactNumber, formatExactNumber, momentWords } from './format.js';

test('a span of work reads in the reader\'s language, with the unit a person says', () => {
  expect(durationWords(12_000, 'en')).toBe('12 sec');
  expect(durationWords(214_000, 'en')).toBe('3 min 34 sec');
  expect(durationWords(3_725_000, 'en')).toBe('1 hr 02 min');
  expect(durationWords(214_000, 'ru')).toBe('3 мин 34 с');
  expect(durationWords(0, 'en')).toBe('0 sec');
});

test('a moment reads with the month\'s name in the reader\'s language, never a bare numeric date', () => {
  expect(momentWords('2026-11-15T02:09:29.000Z', 'en')).toContain('Nov');
  expect(momentWords('2026-11-15T02:09:29.000Z', 'ru')).toContain('нояб');
  expect(momentWords('not a date', 'en')).toBe('not a date');
});

test('a large count reads compactly in the reader\'s language, and a small one stays exact', () => {
  // The figures of ALX-3464's own run: the reader reads a million at a glance instead of counting digits.
  expect(formatCompactNumber(0, 'ru')).toBe('0');
  expect(formatCompactNumber(232, 'ru')).toBe('232');
  expect(formatCompactNumber(2_302, 'ru')).toBe('2,3\u00a0тыс.');
  expect(formatCompactNumber(74_304, 'ru')).toBe('74,3\u00a0тыс.');
  expect(formatCompactNumber(1_064_832, 'ru')).toBe('1,06\u00a0млн');
  expect(formatCompactNumber(1_141_438, 'ru')).toBe('1,14\u00a0млн');
  expect(formatCompactNumber(0, 'en')).toBe('0');
  expect(formatCompactNumber(232, 'en')).toBe('232');
  expect(formatCompactNumber(2_302, 'en')).toBe('2.3K');
  expect(formatCompactNumber(74_304, 'en')).toBe('74.3K');
  expect(formatCompactNumber(1_064_832, 'en')).toBe('1.06M');
  expect(formatCompactNumber(1_141_438, 'en')).toBe('1.14M');
});

test('the exact count a tooltip states keeps every digit, grouped the reader\'s way', () => {
  expect(formatExactNumber(1_141_438, 'ru')).toBe('1\u00a0141\u00a0438');
  expect(formatExactNumber(1_141_438, 'en')).toBe('1,141,438');
  expect(formatExactNumber(0, 'ru')).toBe('0');
});
