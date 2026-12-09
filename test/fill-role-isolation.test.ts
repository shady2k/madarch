/**
 * The isolation a fill role's reads run with, as the machine states it (ALX-3285 review of PR #572, major and minor).
 *
 * `pluginsUnconfined` is a person's answer on the preparation page, and a `--role fill` process lives far longer than the
 * answer does: a choice frozen when the role started either refuses every read after a machine without a sandbox was
 * asked late, or keeps running unconfined after the person chose confinement again. The role reads the choice at every
 * pass (`readIsolationNow`, which its pass calls before it serves a file's text or builds a revision); the trial behind
 * `fillIsolation` caches itself, so the pass costs a settings read.
 *
 * A role started with `--home <products home>` reads the settings beside that home: `madarch init --home` writes its
 * answer to `dirname(home)/settings.json`, which is the madarch home of that products home — never the account's own.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readIsolationNow } from '../src/knowledge/fill-role.js';

const ROOT = mkdtempSync(join(tmpdir(), 'madarch-role-isolation-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** One madarch home with the person's isolation answer, as the preparation page writes it. */
function homeWith(name: string, answer: boolean | undefined): string {
  const home = join(ROOT, name);
  rmSync(home, { recursive: true, force: true });
  // `mkdirSync` through the write of the file below; the settings file stands in the madarch home itself.
  const { mkdirSync } = require('node:fs') as typeof import('node:fs');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'settings.json'), `${JSON.stringify(answer === undefined ? {} : { pluginsUnconfined: answer }, null, 2)}\n`);
  return home;
}

test('the isolation is read again after the answer changes, not frozen when a role starts', async () => {
  const home = homeWith('changed', undefined);
  // Nobody has answered: on a machine that cannot confine a plugin the read says why and confines.
  const said: string[] = [];
  expect(await readIsolationNow({ MADARCH_HOME: home, HOME: home }, message => said.push(message))).toBe(false);
  // The person answers "without isolation" while the role runs: the next read takes the new answer.
  homeWith('changed', true);
  expect(await readIsolationNow({ MADARCH_HOME: home, HOME: home })).toBe(true);
  // And the reverse: the answer is withdrawn, and the next read is confined again rather than kept.
  homeWith('changed', undefined);
  expect(await readIsolationNow({ MADARCH_HOME: home, HOME: home }, () => undefined)).toBe(false);
});

test('the settings are the ones beside the products home a role was started with', async () => {
  const home = homeWith('beside', true);
  const other = homeWith('account', undefined);
  // The products home's own settings answer, though the account's madarch home was never asked.
  expect(await readIsolationNow({ MADARCH_HOME: home, HOME: other })).toBe(true);
  expect(await readIsolationNow({ MADARCH_HOME: other, HOME: other }, () => undefined)).toBe(false);
});
