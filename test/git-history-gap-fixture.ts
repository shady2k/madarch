import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitEnv } from './git-env.js';

export function gitHistoryGapFixture(folder: string) {
  const git = (...args: string[]): string => execFileSync('git', ['-C', folder, ...args], {
    encoding: 'utf8',
    env: gitEnv({
      GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
      GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test',
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    }),
  }).trim();
  const commit = (message: string): string => {
    git('add', '-A');
    git('-c', 'commit.gpgsign=false', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  mkdirSync(folder);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(folder, 'kept.txt'), 'initial\n');
  commit('Add ordinary file');

  const priorPath = 'previous-only.txt';
  git('checkout', '-qb', 'previous');
  writeFileSync(join(folder, priorPath), 'only on the previous pin\n');
  const previous = commit('Add file on previous branch');

  git('checkout', '-q', 'main');
  const unreadable = Buffer.concat([Buffer.from(join(folder, 'caf')), Buffer.from([0xe9]), Buffer.from('.txt')]);
  writeFileSync(unreadable, 'unreadable name\n');
  const added = commit('Add path with a raw byte');
  unlinkSync(unreadable);
  const removed = commit('Remove path with a raw byte');
  writeFileSync(join(folder, 'kept.txt'), 'updated\n');
  const next = commit('Update ordinary file');
  return { git, previous, priorPath, added, removed, next };
}
