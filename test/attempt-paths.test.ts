import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { attemptPaths } from '../src/fill/attempt-paths.js';
import { createGitSnapshotSource, type RepositoryPin } from '../src/plugin/repository-snapshot.js';

test('a path grant stays pinned after the checkout moves and excludes other paths and object types', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-path-grant-'));
  const git = (folder: string, ...args: string[]) =>
    execFileSync('git', ['-C', folder, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8' }).trim();
  function repository(id: string): RepositoryPin {
    const folder = join(root, id);
    mkdirSync(join(folder, 'docs'), { recursive: true });
    mkdirSync(join(folder, 'private'));
    writeFileSync(join(folder, 'docs', 'one.txt'), `pinned ${id}\n`);
    writeFileSync(join(folder, 'private', 'two.txt'), 'pinned private\n');
    symlinkSync('../private/two.txt', join(folder, 'docs', 'link'));
    git(folder, 'init', '-q', '-b', 'main');
    git(folder, 'add', '-A');
    git(folder, 'commit', '-qm', 'Add source');
    const first = git(folder, 'rev-parse', 'HEAD');
    git(folder, 'update-index', '--add', '--cacheinfo', `160000,${first},docs/submodule`);
    git(folder, 'commit', '-qm', 'Add submodule entry');
    const commit = git(folder, 'rev-parse', 'HEAD');
    writeFileSync(join(folder, 'docs', 'one.txt'), 'new committed text\n');
    git(folder, 'add', 'docs/one.txt');
    git(folder, 'commit', '-qm', 'Replace text');
    writeFileSync(join(folder, 'docs', 'one.txt'), 'dirty text\n');
    return { id, root: folder, form: 'code', commit };
  }
  try {
    const pins = [repository('app'), repository('library')];
    const reads = attemptPaths({
      identity: { own: '', linked: pins.map(pin => pin.id) },
      snapshots: createGitSnapshotSource(pins), exclusions: [],
      readText: async () => undefined, readPinnedText: async () => undefined,
    }, path => path.startsWith('docs/'), async () => undefined);
    expect(await reads.ls(undefined, undefined)).toMatchObject({ text: 'app/\nlibrary/\n' });
    expect(await reads.ls('app/docs', 'txt')).toMatchObject({ text: 'app/docs/one.txt\n' });
    expect(await reads.grep('pinned', undefined, undefined)).toMatchObject({
      text: '==> app/docs/one.txt <==\napp/docs/one.txt:1:pinned app\n==> library/docs/one.txt <==\nlibrary/docs/one.txt:1:pinned library\n',
    });
    expect(await reads.cat(['library/docs/one.txt:1-1', 'app/docs/one.txt'])).toMatchObject({
      text: '==> library/docs/one.txt <==\n1: pinned library\n==> app/docs/one.txt <==\n1: pinned app\n',
    });
    for (const path of ['app/private/two.txt', 'app/docs/link', 'app/docs/submodule/file', 'docs/one.txt', 'app/../private/two.txt']) {
      await expect(reads.cat([path])).rejects.toThrow();
      await expect(reads.ls(path, undefined)).rejects.toThrow();
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
