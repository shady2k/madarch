import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeProduct } from './knowledge-fixture.js';

test('wiki assets negotiate gzip under both home and product URLs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-wiki-assets-'));
  try {
    const home = join(root, 'products');
    const repository = join(root, 'repository');
    const app = join(root, 'app');
    const assets = join(app, 'assets');
    mkdirSync(assets, { recursive: true });
    mkdirSync(repository);
    makeProduct(home, 'sample', repository);
    const names = ['index.js', 'theme.css', 'fixture.json', 'graph.svg'];
    for (const name of names) writeFileSync(join(assets, name), name.repeat(400));

    const server = await startServer({ productHome: home, appFolder: app, fillProcess: false, port: 0, log: () => undefined });
    try {
      for (const name of names) for (const base of ['', '/products/sample']) {
        const url = `${server.url}${base}/assets/${name}`;
        const compressed = await browserFetch(url, { headers: { 'accept-encoding': 'br, gzip;q=0.5' } });
        const plain = await browserFetch(url, { headers: { 'accept-encoding': 'gzip;q=0, *;q=1' } });
        expect(compressed.status, url).toBe(200);
        expect(plain.status, url).toBe(200);
        expect(compressed.headers.get('content-encoding')).toBe('gzip');
        expect(plain.headers.get('content-encoding')).toBeNull();
        expect(compressed.headers.get('vary')).toBe('Accept-Encoding');
        expect(plain.headers.get('vary')).toBe('Accept-Encoding');
        expect(compressed.headers.get('content-type')).toBe(plain.headers.get('content-type'));
        expect(await compressed.text()).toBe(name.repeat(400));
        expect(await plain.text()).toBe(name.repeat(400));
      }
      const rebuilt = 'rebuilt'.repeat(400);
      writeFileSync(join(assets, 'index.js'), rebuilt);
      const fresh = await browserFetch(`${server.url}/assets/index.js`, { headers: { 'accept-encoding': 'gzip' } });
      expect(fresh.headers.get('content-encoding')).toBe('gzip');
      expect(await fresh.text()).toBe(rebuilt);
    } finally {
      await server.stop();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
