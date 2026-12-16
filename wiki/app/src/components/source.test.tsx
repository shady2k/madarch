import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { boundFileText, FILE_TEXT_MAX_BYTES } from '../../../../src/knowledge/file-text-shape.js';
GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { highlightLines } = await import('./file-highlight.js');
const { SourceSection, SourcePageSection } = await import('./source.js');
const { setWikiLanguage } = await import('../i18n.js');
import type { SectionContext } from './types.js';
afterAll(() => GlobalRegistrator.unregister());
beforeAll(async () => {
  // The source keeps pagination disabled until highlighting finishes. Load
  // Shiki's grammars before the tests drive pagination with React's act().
  await highlightLines('SELECT 1;', 'sql');
});
const mounted = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const close of mounted) await close();
});
const requests: { query: string; variables: Record<string, unknown> }[] = [];
let response: unknown;
let file: { readonly id: string; readonly kind: string } | null;
beforeEach(async () => {
  await setWikiLanguage('en');
  requests.length = 0;
  file = { id: 'file/core/src/a.ts', kind: 'fixture.file' };
  response = { text: 'const a = 1;\n', blob: 'first', language: 'typescript', lines: 40, binary: false, from: 12, complete: false, next: { line: 13, column: 1 } };
  globalThis.fetch = (async (input, init) => {
    expect(String(input)).toBe('/products/shop/graphql');
    requests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ data: { source: response == null ? null : { ...response as object, fileId: file?.id ?? null, fileKind: file?.kind ?? null } } }));
  }) as typeof fetch;
});
function context(data: unknown, params = { path: '.', urlPath: 'url', repoVariable: 'repo', pathVariable: 'path' } as Record<string, unknown>): SectionContext {
  return { data, section: { id: 'source', alias: 'source', on: 'root', replace: false, line: 1, component: 'source', params }, variables: { repo: 'core', path: 'src/a.ts' }, language: 'en', base: '/products/shop', busy: false, open() {}, reload() {}, renderSection() { return null; }, product: null, navigation: null, pageName: 'source' };
}
async function mount(component: typeof SourceSection, data: unknown, params?: Record<string, unknown>, variables = context(data).variables) {
  const box = document.createElement('div'); document.body.append(box);
  const root = createRoot(box);
  const close = async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      mounted.delete(close);
      box.remove();
    }
  };
  mounted.add(close);
  await act(async () => { root.render(createElement(component, { context: { ...context(data, params), variables } })); });
  return { box, close };
}

test('retained evidence only reads on disclosure, and a missing target never requests a current file', async () => {
  const params = { evidencePath: 'evidence', repositoryPath: 'trail', repositoryKind: 'fixture.repository' };
  const trail = [{ kind: 'fixture.repository', label: 'core' }];
  const locator = { path: 'db/schema.sql', lineStart: 12, lineEnd: 13 };
  const missing = await mount(SourceSection, { trail, evidence: { locator } }, params);
  expect(missing.box.textContent).toContain('The graph holds no source location.');
  expect(requests).toHaveLength(0);
  await missing.close();
  const targetUid = '8a7bdd75-1b04-4a51-be0f-6e0f5e8bbca3';
  const comment = '-- ' + 'x'.repeat(8192);
  const statements = ['const a = 1;', ...Array.from({ length: Math.ceil(FILE_TEXT_MAX_BYTES / comment.length) }, () => comment), '-- end'];
  const retainedText = statements.join('\n') + '\n';
  const lastLine = locator.lineStart + statements.length - 1;
  locator.lineEnd = lastLine;
  const first = boundFileText(retainedText, locator.lineStart);
  expect(first.next?.column).toBe(1);
  expect(first.next?.line).toBeGreaterThan(locator.lineStart);
  const source = { blob: 'first', language: null, lines: lastLine, binary: false };
  response = { ...source, ...first, from: locator.lineStart };
  const pinned = await mount(SourceSection, {
    trail, claims: [{ selected: false, evidence: [{ locator }] }, { selected: true, evidence: [{ locator, targetUid }] }],
  }, { assertionsPath: 'claims', repositoryPath: params.repositoryPath, repositoryKind: params.repositoryKind });
  expect(requests).toHaveLength(0);
  const disclosure = pinned.box.querySelector('details')!;
  await act(async () => {
    disclosure.open = true;
    disclosure.dispatchEvent(new window.Event('toggle'));
  });
  expect(requests[0]?.variables).toEqual({ repository: 'core', path: 'db/schema.sql', from: 12, to: lastLine, evidenceTarget: targetUid });
  expect(requests[0]?.query).toContain('$evidenceTarget: ID!');
  expect(pinned.box.querySelector('[data-testid="source-excerpt"]')?.textContent).toContain('const a = 1;');
  expect(pinned.box.querySelector('a')?.getAttribute('href')).toBe(
    `/products/shop/p/source-evidence?repo=core&path=db%2Fschema.sql&line=12&end=${lastLine}&evidenceTarget=${targetUid}#L12`,
  );
  response = { ...source, ...boundFileText(retainedText.slice(first.text.length), first.next!.line), from: first.next!.line };
  const more = pinned.box.querySelector('button');
  expect(more?.disabled).toBe(false);
  await act(async () => { more!.click(); });
  expect(pinned.box.querySelector('[data-testid="source-excerpt"]')?.textContent).toStartWith('12  ');
  expect(pinned.box.querySelector('[data-testid="source-excerpt"]')?.textContent).toContain(`${lastLine}  -- end`);
  await pinned.close();
});
test('a citation reads its exact line range from GraphQL, names its source address and the host', async () => {
  const view = await mount(SourceSection, { repository: 'core', path: 'src/a.ts', lineStart: 12, lineEnd: 20, url: 'https://example.org/core/blob/main/src/a.ts#L12' });
  expect(requests[0]?.variables).toEqual({ repository: 'core', path: 'src/a.ts', from: 12, to: 20 });
  expect(view.box.textContent).toContain('core: src/a.ts:12-20');
  expect(view.box.textContent).toContain('typescript');
  expect(view.box.textContent).toContain('const a = 1;');
  expect(view.box.querySelector('[data-testid="source-excerpt"]')?.textContent).toStartWith('12  ');
  expect(view.box.querySelector('[data-testid="source-excerpt"] [style]')).not.toBeNull();
  expect(view.box.textContent).toContain('Showing 1 of 9 cited lines.');
  expect(view.box.querySelector('a')?.getAttribute('href')).toBe('/products/shop/e/fixture.file/file%2Fcore%2Fsrc%2Fa.ts#L12');
  const web = view.box.querySelector('a[target="_blank"]');
  expect(web?.textContent).toBe('Open on example.org');
  expect(web?.getAttribute('rel')).toContain('noopener');
  await view.close();
});
test('missing locations do not request guessed sources and non-web URLs do not become links', async () => {
  const missing = await mount(SourceSection, { repository: null, path: 'src/a.ts', lineStart: null, lineEnd: null });
  expect(requests).toHaveLength(0);
  expect(missing.box.textContent).toContain('The graph holds no source location.');
  await missing.close();
  response = { text: '', language: null, lines: 0, binary: true, from: 1, complete: true, next: null };
  const binary = await mount(SourceSection, { repository: 'core', path: 'image.bin', lineStart: null, lineEnd: null, url: 'javascript:alert(1)' });
  expect(binary.box.textContent).toContain('binary file');
  expect(binary.box.querySelector('a[target="_blank"]')).toBeNull();
  await binary.close();
});
test('the source template draws source with repository and line-count badges', async () => {
  response = { text: 'hello\n', language: null, lines: 1, binary: false, from: 1, complete: true, next: null };
  const view = await mount(SourcePageSection, {});
  expect(requests[0]?.variables).toEqual({ repository: 'core', path: 'src/a.ts', from: 1 });
  expect(view.box.textContent).toContain('core');
  expect(view.box.textContent).toContain('1 lines');
  expect(view.box.querySelector('.file-source-code')?.textContent).toBe('hello');
  expect(view.box.querySelector('#L1 a')?.getAttribute('href')).toBe('#L1');
  await view.close();
});

test('retained navigation keeps its range and refuses invalid or missing snapshots', async () => {
  const params = { repoVariable: 'repo', pathVariable: 'path', lineVariable: 'line', endVariable: 'end', evidenceVariable: 'evidenceTarget' };
  const include = { repo: 'core', path: 'db/schema.sql', line: 12, end: 13 };
  const invalid = await mount(SourcePageSection, {}, params, { ...include, evidenceTarget: 'invalid' });
  expect(invalid.box.querySelector('[role="alert"]')).not.toBeNull();
  expect(requests).toHaveLength(0);
  await invalid.close();

  response = null;
  const evidenceTarget = '8a7bdd75-1b04-4a51-be0f-6e0f5e8bbca3';
  const missing = await mount(SourcePageSection, {}, params, { ...include, evidenceTarget });
  expect(missing.box.querySelector('[role="alert"]')).not.toBeNull();
  expect(requests.map(request => request.variables)).toEqual([{ repository: 'core', path: 'db/schema.sql', from: 12, to: 13, evidenceTarget }]);
  await missing.close();
});
test('a missing graph source is an explicit error', async () => {
  response = null;
  const view = await mount(SourceSection, { repository: 'core', path: 'gone.ts', lineStart: null, lineEnd: null });
  expect(view.box.querySelector('[role="alert"]')?.textContent).toContain('The graph holds no text for this file.');
  await view.close();
});


test('source continuation pins the blob and exact inside-line cursor, appending both ranges', async () => {
  response = { text: 'hel', blob: 'first', language: null, lines: 1, binary: false, from: 1, complete: false, next: { line: 1, column: 4 } };
  const view = await mount(SourcePageSection, {});
  response = { text: 'lo\n', blob: 'first', language: null, lines: 1, binary: false, from: 1, complete: true, next: null };
  await act(async () => { view.box.querySelector('button')?.click(); });
  expect(requests[1]?.variables).toEqual({ repository: 'core', path: 'src/a.ts', from: 1, fromColumn: 4, blob: 'first' });
  expect(view.box.querySelector('.file-source-code')?.textContent).toBe('hello');
  expect(view.box.querySelector('button')).toBeNull();
  await view.close();
});

test('a moved blob replaces old source rather than mixing revisions', async () => {
  response = { text: 'old\n', blob: 'first', language: null, lines: 2, binary: false, from: 1, complete: false, next: { line: 2, column: 1 } };
  const view = await mount(SourcePageSection, {});
  response = { text: 'new\n', blob: 'second', moved: true, language: null, lines: 1, binary: false, from: 1, complete: true, next: null };
  await act(async () => { view.box.querySelector('button')?.click(); });
  expect(view.box.querySelector('.file-source-code')?.textContent).toBe('new');
  expect(view.box.textContent).not.toContain('old');
  expect(view.box.textContent).toContain('The file changed');
  await view.close();
});

test('a malformed citation is refused instead of filling missing coordinates', async () => {
  const { decodeCitation } = await import('../../../../src/page-contract/citation.js');
  expect(() => decodeCitation({ path: 'src/a.ts' }, 'wiki/app/src/components/source.test.tsx')).toThrow('citation');
  expect(requests).toHaveLength(0);
});

/**
 * A retained source is a citation opened as a page (ALX-3114): the reader sees which file it is, the path is a link, and
 * «Open the full file» walks to the whole file at the first cited line. The pinned read asks for the file's own entity, so
 * the page knows the file it shows and not only the text it was quoted from.
 */
for (const linked of [true, false]) test(`a retained source walks to ${linked ? 'the file entity' : 'the source template'} at the cited line`, async () => {
  file = linked ? { id: 'graph-file', kind: 'fixture.file' } : null;
  const opened: string[] = [];
  response = { text: 'const a = 1;\n', blob: 'first', language: 'typescript', lines: 739, binary: false, from: 72, complete: false, next: null };
  const params = { repoVariable: 'repo', pathVariable: 'path', lineVariable: 'line', endVariable: 'end', evidenceVariable: 'evidenceTarget' };
  const evidenceTarget = '8a7bdd75-1b04-4a51-be0f-6e0f5e8bbca3';
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  const base = {
    section: { id: 'source', alias: 'source', on: 'root', replace: false, line: 1, component: 'source', params },
    data: {}, variables: { repo: 'core', path: 'src/adapters/schemas/graph-definition.ts', line: 72, end: 77, evidenceTarget },
    language: 'en', base: '/products/shop', busy: false, open: (href: string) => { opened.push(href); }, reload() {},
    renderSection() { return null; }, product: null, navigation: null, pageName: 'source-evidence',
  } as unknown as SectionContext;
  try {
    await act(async () => { root.render(createElement(SourcePageSection, { context: base })); });
    // The pinned read names the file's entity, not only its retained text.
    expect(requests[0]?.query).toContain('fileId fileKind');
    expect(requests[0]?.variables).toEqual({ repository: 'core', path: 'src/adapters/schemas/graph-definition.ts', from: 72, to: 77, evidenceTarget });
    // The file that is open is named, and the page says this is the retained version of it.
    expect(box.querySelector('[data-testid="source-file-name"]')?.textContent).toBe('graph-definition.ts');
    expect(box.textContent).toContain('graph-definition.ts');
    expect(box.textContent).toContain('Retained version');
    const href = linked
      ? '/products/shop/e/fixture.file/graph-file#L72'
      : '/products/shop/p/source?repo=core&path=src%2Fadapters%2Fschemas%2Fgraph-definition.ts&line=72#L72';
    expect(box.querySelector('[data-testid="source-path"]')?.getAttribute('href')).toBe(href);
    const full = box.querySelector('[data-testid="source-open-full"]')!;
    expect(full.textContent).toBe('Open the full file');
    expect(full.getAttribute('href')).toBe(href);
    // Both walks go through the wiki's own navigation, not a new tab.
    expect(full.getAttribute('target')).toBeNull();
    await act(async () => { full.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })); });
    expect(opened).toEqual([href]);
    await act(async () => { box.querySelector<HTMLElement>('[data-testid="source-path"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })); });
    expect(opened).toEqual([href, href]);
  } finally {
    await act(async () => { root.unmount(); });
    box.remove();
  }
});
