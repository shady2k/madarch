import { expect, test } from 'bun:test';
import { pathExclusion } from '../plugins/git/reader.js';
import { excludedPath, classOfPath } from '../plugins/disk/reader.js';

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
];

test('git and disk apply the same compiled path patterns', () => {
  for (const [pattern, path, expected] of cases) {
    expect(pathExclusion([pattern])(path)).toBe(expected);
    expect(excludedPath(path, [pattern])).toBe(expected);
    expect(classOfPath(path, [{ name: 'matched', paths: [pattern] }]) === 'matched').toBe(expected);
  }
});
