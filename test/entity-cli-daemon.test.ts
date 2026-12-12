/** Published entity operations use the shared HTTP client and report a missing daemon. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { authoredFixture } from './authored-fixture.js';

const ROOT = resolve(import.meta.dir, '..');

test('entity CLI explains how to start the local API when there is no daemon', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-entity-daemon-'));
  try {
    const home = join(work, 'products');
    const product = await authoredFixture(home, 'notes', false);
    const child = Bun.spawnSync([process.execPath, join(ROOT, 'scripts', 'madarch.ts'),
      'entity', 'list', 'note', '--product', product, '--home', home, '--json'], { cwd: work });
    expect(child.exitCode).toBe(1);
    expect(JSON.parse(child.stdout.toString())).toMatchObject({
      error: { code: 'OPERATION_UNAVAILABLE', message: expect.stringContaining('Run madarch start') },
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
