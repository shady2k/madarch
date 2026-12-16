import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunPinsOf, bunVersionRefusal } from '../scripts/build-binary.js';

const scratch: string[] = [];

function scratchRepo(): string {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-bun-gate-'));
  scratch.push(folder);
  return folder;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

afterEach(() => {
  for (const folder of scratch.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('the bun version gate of the binary build', () => {
  test('reads the release pin and every plugin pin from the repository', () => {
    const pins = bunPinsOf();
    expect(pins[0]?.source).toBe('package.json#packageManager');
    const plugins = pins.filter((pin) => pin.source.startsWith('plugins/'));
    expect(plugins.length).toBeGreaterThan(0);
    for (const pin of plugins) {
      expect(pin.source).toMatch(/^plugins\/[^/]+\/plugin\.json$/);
      expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  test('refuses a build run by another bun, naming the running version, the required one and each source', () => {
    const pins = [
      { source: 'package.json#packageManager', version: '1.4.2' },
      { source: 'plugins/agent-fill/plugin.json', version: '1.4.2' },
    ];
    expect(bunVersionRefusal('1.4.2', pins)).toBeUndefined();
    const refusal = bunVersionRefusal('1.4.5', pins);
    expect(refusal).toBeDefined();
    expect(refusal).toContain('bun 1.4.5');
    expect(refusal).toContain('package.json#packageManager requires bun 1.4.2');
    expect(refusal).toContain('plugins/agent-fill/plugin.json requires bun 1.4.2');
    expect(refusal).toContain('Run this build under bun 1.4.2');
  });

  test('names only the pins that disagree when one plugin names another version', () => {
    const pins = [
      { source: 'package.json#packageManager', version: '1.4.2' },
      { source: 'plugins/agent-fill/plugin.json', version: '1.4.2' },
      { source: 'plugins/disk/plugin.json', version: '1.4.3' },
    ];
    const refusal = bunVersionRefusal('1.4.2', pins);
    expect(refusal).toContain('plugins/disk/plugin.json requires bun 1.4.3');
    expect(refusal).not.toContain('plugins/agent-fill/plugin.json');
    expect(refusal).toContain('Run this build under bun 1.4.3');
  });

  test('collects package.json and plugins in code-point order from a checkout folder', () => {
    const root = scratchRepo();
    writeJson(join(root, 'package.json'), { packageManager: 'bun@1.2.3' });
    for (const [folder, version] of [['zeta', '1.2.3'], ['alpha', '1.2.3']] as const) {
      mkdirSync(join(root, 'plugins', folder), { recursive: true });
      writeJson(join(root, 'plugins', folder, 'plugin.json'), { runtime: { name: 'bun', version } });
    }
    expect(bunPinsOf(root)).toEqual([
      { source: 'package.json#packageManager', version: '1.2.3' },
      { source: 'plugins/alpha/plugin.json', version: '1.2.3' },
      { source: 'plugins/zeta/plugin.json', version: '1.2.3' },
    ]);
  });

  test('refuses a package pin or plugin runtime pin it cannot read', () => {
    const root = scratchRepo();
    writeJson(join(root, 'package.json'), { packageManager: 'npm@10.0.0' });
    expect(() => bunPinsOf(root)).toThrow('packageManager must pin bun');
    writeJson(join(root, 'package.json'), { packageManager: 'bun@1.2.3' });
    mkdirSync(join(root, 'plugins', 'disk'), { recursive: true });
    writeJson(join(root, 'plugins', 'disk', 'plugin.json'), { runtime: { name: 'bun' } });
    expect(() => bunPinsOf(root)).toThrow('runtime.version must name');
  });
});
