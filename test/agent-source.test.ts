/**
 * `Query.source` for a fill's agent (ALX-2178, section 1; decision 0037): the pinned blobs of the repositories the
 * product links, and never the product's own checkout (`ALX-1937`). The expectations here are the review's own cases
 * (ALX-2209): an exclusion is matched against the canonical path, so `./.env` is no way around it; a blob that is no
 * UTF-8 text is answered as binary with the bytes git holds; and a range whose blob the tree no longer holds says
 * `moved` rather than answering another revision's text in silence.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFileText } from '../src/knowledge/file-text-kind.js';
import { agentSourceReads } from '../src/plugin/agent-source.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';

const EXCLUDE = ['.env', 'secrets/**'];

/** The manifest shapes the exclusions the agent's reads hold to: a product that leaves out its secrets. */
const manifest = { file: 'madarch/catalog.yaml', kinds: new Map([['code.file', { name: 'code.file', exclude: EXCLUDE }]]) } as unknown as KindsManifest;

/** A repository with a text file, an excluded file and folder, a binary blob, and a second commit that edits the text. */
interface Fixture {
  readonly root: string;
  /** The first commit's `src/hello.ts`. */
  readonly helloFirst: string;
  /** The second commit's `src/hello.ts`. */
  readonly helloSecond: string;
  /** The image in both commits. */
  readonly png: string;
  /** The excluded file's and folder's own blobs, so a refusal is the exclusion's and not a blob mismatch. */
  readonly env: string;
  readonly key: string;
  dispose(): void;
}

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-source-'));
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'secrets'), { recursive: true });
  writeFileSync(join(root, 'src', 'hello.ts'), 'export const hello = 1;\n');
  writeFileSync(join(root, '.env'), 'API_SECRET=super-secret-value\n');
  writeFileSync(join(root, 'secrets', 'key.txt'), 'PRIVATE_KEY_DATA\n');
  writeFileSync(join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]));
  git('add', '-A');
  git('commit', '-qm', 'one');
  const helloFirst = git('rev-parse', 'HEAD:src/hello.ts').trim();
  const png = git('rev-parse', 'HEAD:logo.png').trim();
  const env = git('rev-parse', 'HEAD:.env').trim();
  const key = git('rev-parse', 'HEAD:secrets/key.txt').trim();
  writeFileSync(join(root, 'src', 'hello.ts'), 'export const hello = 2;\nexport const greeting = "hi";\n');
  git('add', '-A');
  git('commit', '-qm', 'two');
  const helloSecond = git('rev-parse', 'HEAD:src/hello.ts').trim();
  return { root, helloFirst, helloSecond, png, env, key, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test('an exclusion holds against the canonical path: a leading "./" is no way around it', async () => {
  const f = fixture();
  try {
    const reads = agentSourceReads([{ id: 'app', form: 'code', root: f.root, commit: 'HEAD' }], manifest);
    expect(await reads.readPinnedText('app', 'src/hello.ts', EXCLUDE, { from: 1 })).toMatchObject({ text: 'export const hello = 2;\nexport const greeting = "hi";\n', blob: f.helloSecond });
    expect(await reads.readPinnedText('app', './src/hello.ts', EXCLUDE, { from: 1 })).toMatchObject({ blob: f.helloSecond });
    // The excluded file and folder are absent under either spelling, through both reads.
    for (const [path, blob] of [['.env', f.env], ['./.env', f.env], ['secrets/key.txt', f.key], ['./secrets/key.txt', f.key]] as const) {
      expect(await reads.readPinnedText('app', path, EXCLUDE, { from: 1 })).toBeUndefined();
      expect(await reads.readText({ repository: 'app', path, blob, moved: false, from: 1 })).toBeUndefined();
    }
    // A caller's own list is no shorter than the manifest's: the manifest's exclusions hold either way.
    expect(await reads.readPinnedText('app', './.env', [], { from: 1 })).toBeUndefined();
    expect(await reads.readText({ repository: 'app', path: './secrets/key.txt', blob: f.key, moved: false, from: 1 })).toBeUndefined();
  } finally {
    f.dispose();
  }
});

test('a blob that is no UTF-8 text is answered as binary with git\'s own bytes and id', async () => {
  const f = fixture();
  try {
    const reads = agentSourceReads([{ id: 'app', form: 'code', root: f.root, commit: 'HEAD' }], manifest);
    const answer = await reads.readPinnedText('app', 'logo.png', EXCLUDE, { from: 1 });
    expect(answer).toEqual({ from: 1, text: '', lines: 0, bytes: 12, binary: true, complete: true, next: null, blob: f.png });
    expect(answer === undefined || 'moved' in answer).toBe(false);
    expect(JSON.stringify(answer)).not.toContain('\uFFFD');
    expect(await reads.readText({ repository: 'app', path: 'logo.png', blob: f.png, moved: false, from: 1 })).toMatchObject({ binary: true, bytes: 12, blob: f.png, text: '', lines: 0 });
  } finally {
    f.dispose();
  }
});

test('a range whose blob the tree no longer holds says moved, on both reads', async () => {
  const f = fixture();
  try {
    const reads = agentSourceReads([{ id: 'app', form: 'code', root: f.root, commit: 'HEAD' }], manifest);
    // The caller asks lines 2 to 3 of the revision it holds, and the pin stands at a later one.
    const pinned = await reads.readPinnedText('app', 'src/hello.ts', EXCLUDE, { blob: f.helloFirst, from: 2, to: 3 });
    expect(pinned).toMatchObject({ moved: true, from: 1, blob: f.helloSecond, text: 'export const hello = 2;\nexport const greeting = "hi";\n' });
    expect(pinned?.['to']).toBeUndefined();
    // The executor already knows the blob moved: a range it passes as moved is answered as moved.
    const asked = await reads.readText({ repository: 'app', path: 'src/hello.ts', blob: f.helloSecond, moved: true, from: 2 });
    expect(asked).toMatchObject({ moved: true, from: 1, blob: f.helloSecond, lines: 2 });
    // A range that did not move is answered as asked, with no `moved` field at all.
    const still = await reads.readText({ repository: 'app', path: 'src/hello.ts', blob: f.helloSecond, moved: false, from: 2 });
    expect(still).toMatchObject({ from: 2, text: 'export const greeting = "hi";\n', binary: false });
    expect(still?.['moved']).toBeUndefined();
  } finally {
    f.dispose();
  }
});

test('a path or blob the pinned commit does not hold is no answer, and the product\'s own repository is none of them', async () => {
  const f = fixture();
  try {
    const reads = agentSourceReads([{ id: 'app', form: 'code', root: f.root, commit: 'HEAD' }], manifest);
    expect(await reads.readPinnedText('app', 'src/no-such-file.ts', EXCLUDE, { from: 1 })).toBeUndefined();
    expect(await reads.readPinnedText('app', 'src', EXCLUDE, { from: 1 })).toBeUndefined();
    expect(await reads.readPinnedText('no-such-repository', 'src/hello.ts', EXCLUDE, { from: 1 })).toBeUndefined();
    expect(await reads.readText({ repository: 'app', path: 'src/hello.ts', blob: '0'.repeat(40), moved: false, from: 1 })).toBeUndefined();
    // The product's own checkout is not one of the agent's sources (ALX-1937), even when it is pinned among them.
    const own = agentSourceReads([
      { id: 'demo', form: 'product', root: f.root, commit: 'HEAD' },
      { id: 'app', form: 'code', root: f.root, commit: 'HEAD' },
    ], manifest);
    expect(own.identity).toEqual({ own: '', linked: ['app'] });
    expect(await own.readPinnedText('demo', 'src/hello.ts', EXCLUDE, { from: 1 })).toBeUndefined();
    expect(await own.readText({ repository: 'demo', path: 'src/hello.ts', blob: f.helloSecond, moved: false, from: 1 })).toBeUndefined();
    expect(await own.readPinnedText('app', 'src/hello.ts', EXCLUDE, { from: 1 })).toMatchObject({ blob: f.helloSecond });
  } finally {
    f.dispose();
  }
});


test('a renamed file role supplies exclusions to both agent source reads', async () => {
  const f = fixture();
  try {
    const renamed = { ...manifest, kinds: new Map([['sample.document', {
      name: 'sample.document',
      fileText: { repository: 'parent', path: 'location', blob: 'revision' },
      keyEdges: [{ role: 'parent', edge: 'sample.ownership', direction: 'from' }],
      exclude: ['local-only/**'],
    }]]) } as unknown as KindsManifest;
    const path = 'local-only/note.txt';
    execFileSync('git', ['-C', f.root, 'mv', 'secrets', 'local-only']);
    execFileSync('git', ['-C', f.root, 'mv', 'local-only/key.txt', path]);
    execFileSync('git', ['-C', f.root, 'commit', '-qm', 'renamed']);
    const reads = agentSourceReads([{ id: 'app', form: 'code', root: f.root, commit: 'HEAD' }], renamed);
    expect(await reads.readPinnedText('app', 'src/hello.ts', [], { from: 1 })).toMatchObject({ blob: f.helloSecond });
    expect(await reads.readPinnedText('app', path, [], { from: 1 })).toBeUndefined();
    expect(await reads.readText({ repository: 'app', path, blob: f.key, moved: false, from: 1 })).toBeUndefined();
  } finally {
    f.dispose();
  }
});

test('starter exclusions apply only when the manifest declares no file-text roles', async () => {
  const f = fixture();
  try {
    execFileSync('git', ['-C', f.root, 'mv', 'secrets', 'node_modules']);
    execFileSync('git', ['-C', f.root, 'commit', '-qm', 'starter exclusions']);
    const pins = [{ id: 'app', form: 'code', root: f.root, commit: 'HEAD' }] as const;
    const legacy = agentSourceReads(pins, { ...manifest, kinds: new Map() });
    expect(await legacy.readPinnedText('app', 'src/hello.ts', [], { from: 1 })).toMatchObject({ blob: f.helloSecond });
    expect(await legacy.readPinnedText('app', 'node_modules/key.txt', [], { from: 1 })).toBeUndefined();
    const declared = { ...manifest, kinds: new Map([['sample.document', {
      name: 'sample.document',
      fileText: { repository: 'parent', path: 'location', blob: 'revision' },
    }]]) } as unknown as KindsManifest;
    expect(resolveFileText(declared).exclusions).toEqual([]);
    const explicit = agentSourceReads(pins, declared);
    expect(await explicit.readPinnedText('app', 'node_modules/key.txt', [], { from: 1 })).toMatchObject({ blob: f.key });
  } finally {
    f.dispose();
  }
});
