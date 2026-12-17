import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createsAndServes } from '../scripts/build-binary.js';

test.skipIf(process.platform === 'win32')('smoke retains timeout and last complete startup phase beyond log tail', async () => {
  const home = mkdtempSync(join(tmpdir(), 'smoke-phase-'));
  try {
    const executable = join(home, 'init');
    writeFileSync(executable, '#!/bin/sh\nprintf "madarch-start-phase: listener\\n" > "$3/.madarch-daemon.log"\nprintf "%05000d\\n" 0 >> "$3/.madarch-daemon.log"\nexec sleep 10\n');
    chmodSync(executable, 0o755);
    const result = await createsAndServes(executable, home, 1234, process.env, 200);
    expect(result).toContain('ETIMEDOUT');
    expect(result).toContain('last start phase: listener');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test.skipIf(process.platform === 'win32')('smoke reports nonzero exit and spawn failure honestly', async () => {
  const home = mkdtempSync(join(tmpdir(), 'smoke-fail-'));
  try {
    const executable = join(home, 'init');
    writeFileSync(executable, '#!/bin/sh\nexit 7\n');
    chmodSync(executable, 0o755);
    const failed = await createsAndServes(executable, home, 1234, process.env, 200);
    expect(failed).toContain('exit 7');
    expect(failed).toContain('phase not recorded');
    expect(failed).not.toContain('ETIMEDOUT');
    const missing = await createsAndServes(join(home, 'missing'), home, 1234, process.env, 200);
    expect(missing).toContain('ENOENT');
    expect(missing).not.toContain('exit null');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test.skipIf(process.platform === 'win32')('smoke ignores old and incomplete phase records', async () => {
  const home = mkdtempSync(join(tmpdir(), 'smoke-incomplete-'));
  try {
    const executable = join(home, 'init');
    writeFileSync(join(home, '.madarch-daemon.log'), 'madarch-start-phase: sandbox\n');
    writeFileSync(executable, '#!/bin/sh\nprintf "madarch-start-phase: manifests\nmadarch-start-phase: listener" >> "$3/.madarch-daemon.log"\nexit 1\n');
    chmodSync(executable, 0o755);
    const result = await createsAndServes(executable, home, 1234, process.env, 200);
    expect(result).toContain('last start phase: manifests');
    expect(result).not.toContain('last start phase: listener');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
