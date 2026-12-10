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

/** The digit groups Intl writes, with the spaces it uses as its own, so a comparison reads one way on every engine. */
const plain = (text: string): string => text.replace(/[\u00a0\u202f]/gu, ' ');

test('a count reads short where a reader scans it and in full where a mouse rests on it (ALX-3464)', () => {
  // A count under a thousand is its own compact form: no unit word stands where the number is the whole answer.
  expect(formatCompactNumber(0, 'ru')).toBe('0');
  expect(formatCompactNumber(232, 'ru')).toBe('232');
  expect(plain(formatCompactNumber(2_302, 'ru'))).toBe('2,3 тыс.');
  expect(plain(formatCompactNumber(74_304, 'ru'))).toBe('74,3 тыс.');
  expect(plain(formatCompactNumber(1_064_832, 'ru'))).toBe('1,06 млн');
  expect(plain(formatCompactNumber(1_141_438, 'ru'))).toBe('1,14 млн');
  // English has its own units and its own decimal mark.
  expect(formatCompactNumber(2_302, 'en')).toBe('2.3K');
  expect(formatCompactNumber(74_304, 'en')).toBe('74.3K');
  expect(formatCompactNumber(1_141_438, 'en')).toBe('1.14M');
  // The full number keeps the reader's digit groups, and a value that is no number prints nothing rather than NaN.
  expect(plain(formatExactNumber(1_141_438, 'ru'))).toBe('1 141 438');
  expect(formatExactNumber(1_141_438, 'en')).toBe('1,141,438');
  expect(formatCompactNumber(Number.NaN, 'ru')).toBe('');
  expect(formatExactNumber(Number.POSITIVE_INFINITY, 'ru')).toBe('');
});
