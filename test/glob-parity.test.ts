import { expect, test } from 'bun:test';
import { pathExclusion } from '../plugins/git/reader.js';
import { compilePatterns } from '../plugins/disk/glob.js';
import { classMatcher } from '../plugins/disk/reader.js';

const cases: readonly [string, string, boolean][] = [
  ['**/*.ts', 'src/deep/file.ts', true],
  ['**/*.ts', 'file.ts', true],
  ['*.ts', 'src/file.ts', false],
  ['file?.ts', 'file1.ts', true],
  ['!*.ts', 'file.js', true],
  ['!*.ts', 'file.ts', false],
  ['*.{ts,js}', 'file.js', true],
  ['**/*', '.hidden/file', true],
  ['/src/*.ts', 'src/file.ts', true],
  ['file?.ts', 'file12.ts', false],
  ['file?.ts', 'file/.ts', false],
  ['*.ts', 'file.TS', false],
  ['src**/file.ts', 'src/deep/file.ts', true],
  ['#draft.md', '#draft.md', true],
  ['report[1].md', 'report[1].md', true],
  ['report[1].md', 'report1.md', false],
];

test('git and disk apply the same compiled path patterns', () => {
  for (const [pattern, path, expected] of cases) {
    expect(pathExclusion([pattern])(path)).toBe(expected);
    expect(compilePatterns([pattern])(path)).toBe(expected);
    expect(classMatcher([{ name: 'matched', paths: [pattern] }])(path) === 'matched').toBe(expected);
  }
});
