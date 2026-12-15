import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const workflowsDir = resolve('.github/workflows');

function workflowFiles() {
  return readdirSync(workflowsDir).filter((name) => name.endsWith('.yml') || name.endsWith('.yaml')).sort();
}

function workflowLevelEnv(source) {
  const lines = source.split('\n');
  const env = new Map();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === 'jobs:') break;
    if (lines[i] !== 'env:') continue;
    for (i++; i < lines.length; i++) {
      const line = lines[i];
      if (line !== '' && !line.startsWith(' ')) { i--; break; }
      const match = line.match(/^  ([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
      if (match) env.set(match[1], match[2].trim());
    }
  }
  return env;
}

describe('workflows install Puppeteer without downloading Chrome', () => {
  for (const name of workflowFiles()) {
    const source = readFileSync(join(workflowsDir, name), 'utf8');
    if (!source.includes('bun install')) continue;
    it(`${name} skips the Puppeteer browser download`, () => {
      const env = workflowLevelEnv(source);
      assert.equal(env.get('PUPPETEER_SKIP_DOWNLOAD'), '"1"',
        `${name} runs bun install; set workflow-level PUPPETEER_SKIP_DOWNLOAD: "1" so the install does not fetch Chrome from the CDN`);
    });
  }
});
