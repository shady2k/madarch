/**
 * The server's product mode: the wiki's change stream and the app's built
 * files, over one open product and one app folder.
 *
 * There is one wiki app (decision 0029), the knowledge wiki, and its routes
 * are `src/server/knowledge.ts`; what stands here is what every product's
 * wiki shares with it: the Server-Sent Events stream that tells an open page
 * to read again, and the built files of the app, so a page's address can be
 * opened, reloaded and linked.
 *
 * Serving reads the product and changes nothing in it: no write, no git
 * command, no document content in the log. Refusals are JSON naming what was
 * asked for and where it must be looked for, held at the top level as
 * `{"message"}` because the app's reader shows the message straight from that
 * field (wiki/app/src/api.ts).
 */
import { z } from 'zod';
import { withSpanSync } from '../obs/trace.js';
import { readFileSync, statSync } from 'node:fs';
import { join as joinPath, posix, resolve } from 'node:path';
import { isWikiPagePath, wikiPageAddresses } from '../knowledge/addresses.js';
import type { ChangeNotice } from '../knowledge/model.js';
import type { Handled, ReplyMaker } from './http.js';

/** The never-and-then-closer of a stream's tail: the encoded bytes one event line is written in. */
const eventBytes = new TextEncoder();

/**
 * Graph changes that affect a page: the knowledge wiki's fill reads a commit into the graph
 * (decision 0029). They ride the wiki's one change stream: the revision the
 * stream compares carries `revision()`, and a notice from `subscribe` asks the
 * stream at once, so an open page reads again after every commit and no second
 * channel is needed.
 */
export interface OutsideChanges {
  revision(): string;
  /** The revisions each scope stands at (ALX-2181), so an opening notice answers what a reconnecting reader holds. */
  revisions?(): Readonly<Record<'catalogue' | 'fact' | 'run', string>>;
  /** Starts the store's wake for the pages that are open; a stream opens no connection of its own. */
  watch?(): void | Promise<void>;
  subscribe(listener: (notice: ChangeNotice) => void): () => void;
}

/** The graph revision stream. Product files affect pages only after a plugin writes graph opinions. */
function streamingEvents(changes: OutsideChanges, request: Request): Handled {
  let close: () => void = () => {};
  let cancelled = false;
  const stream = new ReadableStream({
    start: (into): void => {
      const write = (line: string): void => { into.enqueue(eventBytes.encode(line)); };
      let lastRevision: string | undefined;
      let ended = false;
      const ask = (notice?: ChangeNotice): void => {
        if (ended) return;
        const revision = notice?.revision ?? changes.revision();
        if (revision === lastRevision && notice?.kinds === undefined && notice?.structure !== true
          && notice?.catalogue === undefined && notice?.fact === undefined && notice?.run === undefined) return;
        lastRevision = revision;
        const scopes: Partial<Record<'catalogue' | 'fact' | 'run', string>> = notice === undefined ? (changes.revisions?.() ?? {}) : notice;
        const data = {
          revision,
          ...(notice?.kinds === undefined ? {} : { kinds: notice.kinds }),
          ...(notice?.facts === undefined ? {} : { facts: notice.facts }),
          ...(notice?.structure === true ? { structure: true } : {}),
          ...(scopes.catalogue === undefined ? {} : { catalogue: scopes.catalogue }),
          ...(scopes.fact === undefined ? {} : { fact: scopes.fact }),
          ...(scopes.run === undefined ? {} : { run: scopes.run }),
        };
        write(`event: change\ndata: ${JSON.stringify(data)}\n\n`);
      };
      // The pages that are open ask the store to wake them (ALX-2181); the stream itself opens no database connection.
      // The opening notice waits for that ask: a `LISTEN` set now compares the store with the revisions the server holds
      // first, so a stream that opens on a store which moved unannounced speaks after that comparison, never before it.
      const watching = Promise.resolve(changes.watch?.()).catch(() => undefined);
      let opened = false;
      const off = changes.subscribe(notice => { if (opened) ask(notice); });
      const keepAlive = setInterval(() => write(': ping\n\n'), 30_000);
      close = (): void => {
        if (ended) return;
        ended = true;
        off();
        clearInterval(keepAlive);
        request.signal.removeEventListener('abort', close);
        if (!cancelled) into.close();
      };
      write('retry: 3000\n\n');
      void watching.then(() => {
        if (ended) return;
        ask();
        opened = true;
      });
      request.signal.addEventListener('abort', close);
      if (request.signal.aborted) close();
    },
    cancel: (): void => { cancelled = true; close(); },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
      },
    }),
  };
}

/** Which app files answer which requests, by extension. */
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
};

/** The change stream and the app's files, over one open product and one app folder. */
export interface WikiPart {
  /** `GET /api/events`: the one change stream. */
  events: (request: Request) => Handled;
  /** The app's built files and its routes' index.html; `undefined` where the server was given no app folder. */
  app: (pathname: string) => Handled | undefined;
}

export function createWikiPart(
  json: ReplyMaker['json'],
  refused: ReplyMaker['refused'],
  changes: OutsideChanges,
  appFolder: string | undefined,
): WikiPart {
  return {
    events: (request) => streamingEvents(changes, request),
    app: appFolder === undefined
      ? (): Handled | undefined => undefined
      : (pathname): Handled | undefined => serveAppFiles(json, refused, appFolder, pathname),
  };
}

/** Read the public sign-in entry and only the assets Vite put in its static import graph. */
export function readLoginApp(appFolder: string | undefined) {
  const assets = new Set<string>();
  if (appFolder === undefined) return { assets };
  try {
    const html = withSpanSync('fs.read', { 'file.path': joinPath(appFolder, 'login.html') }, () =>
      readFileSync(joinPath(appFolder, 'login.html'), 'utf8'));
    const asset = z.string().refine(name => {
      const [folder, file, ...rest] = name.split('/');
      return folder === 'assets' && rest.length === 0 && file !== undefined && file !== '' &&
        file !== '.' && file !== '..' && !file.includes('\\') && !file.includes('%');
    });
    const stored = withSpanSync('fs.read', { 'file.path': joinPath(appFolder, 'wiki-assets.json') }, () =>
      readFileSync(joinPath(appFolder, 'wiki-assets.json'), 'utf8'));
    const manifest = z.record(z.string(), z.object({
      file: z.string(),
      imports: z.array(z.string()).optional(),
      css: z.array(asset).optional(),
      assets: z.array(asset).optional(),
    })).parse(JSON.parse(stored));
    const pending = ['login.html'];
    const visited = new Set<string>();
    for (const name of pending) {
      if (visited.has(name)) continue;
      visited.add(name);
      const entry = manifest[name];
      if (entry === undefined) throw new Error('Missing sign-in asset entry');
      for (const file of [asset.parse(entry.file), ...entry.css ?? [], ...entry.assets ?? []]) assets.add('/' + file);
      pending.push(...entry.imports ?? []);
    }
    for (const font of [
      'GeistVariable.woff2', 'GeistVariable-Italic.woff2',
      'GeistMonoVariable.woff2', 'GeistMonoVariable-Italic.woff2',
      'SourceSerif4Variable-Roman.woff2', 'SourceSerif4Variable-Italic.woff2',
    ]) {
      assets.add('/fonts/' + font);
    }
    return { html, assets };
  } catch {
    return { assets: new Set<string>() };
  }
}

/** A requested app path in POSIX form, without leading slashes, or `undefined` when its escape is malformed. */
function appPathOf(pathname: string): string | undefined {
  try {
    return posix.normalize(decodeURIComponent(pathname).replaceAll('\\', '/')).replace(/^\/+/, '');
  } catch {
    return undefined;
  }
}

/**
 * One built app file under `assets/` — the styles and fonts other surfaces
 * (the products home) read from the same build as the wikis. A file answer
 * or undefined; there is no index fallback and nothing else is offered.
 */
export function serveAppAssets(appFolder: string, pathname: string): Response | undefined {
  const wanted = appPathOf(pathname);
  if (wanted === undefined) return undefined;
  // The built stylesheet names its fonts at the root (`/fonts/…`): a products home answers them too, or the app's own faces never load under a product's prefix.
  const folder = wanted.startsWith('fonts/') ? 'fonts/' : 'assets/';
  if (!wanted.startsWith(folder) || wanted.split('/').includes('..')) return undefined;
  const rest = wanted.slice(folder.length).split('/');
  if (rest.some((part) => part === '')) return undefined;
  const full = joinPath(resolve(appFolder), ...wanted.split('/'));
  try {
    if (!withSpanSync('fs.stat', { 'file.path': full }, () => statSync(full)).isFile()) return undefined;
    const type = CONTENT_TYPES[full.slice(full.lastIndexOf('.'))] ?? 'text/html; charset=utf-8';
    return new Response(withSpanSync('fs.read', { 'file.path': full }, (span) => { const held = readFileSync(full); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; }), { status: 200, headers: { 'content-type': type } });
  } catch { return undefined; }
}

function serveAppFiles(_json: ReplyMaker['json'], refused: ReplyMaker['refused'], appFolder: string, pathname: string): Handled {
  const root = resolve(appFolder);
  const wanted = appPathOf(pathname);
  if (wanted !== undefined && !wanted.split('/').includes('..')) {
    const full = joinPath(root, ...wanted.split('/'));
    try {
      const file = withSpanSync('fs.stat', { 'file.path': full }, () => statSync(full));
      if (file.isFile()) {
        const type = CONTENT_TYPES[full.slice(full.lastIndexOf('.'))] ?? 'text/html; charset=utf-8';
        return { response: new Response(withSpanSync('fs.read', { 'file.path': full }, (span) => { const held = readFileSync(full); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; }), { status: 200, headers: { 'content-type': type } }) };
      }
    } catch {
      // Not held as a file: an app route falls back to index.html below;
      // anything else is a named 404 (finding 6).
    }
  }
  if (!isAppRoute(pathname)) {
    return refused(404, { message: `${import.meta.filename}:164: no such path "${pathname}": the server offers the wiki's API and the app's routes (${APP_ROUTE_PREFIXES.join(', ')})` });
  }
  try {
    const index = withSpanSync('fs.read', { 'file.path': joinPath(root, 'index.html') }, (span) => { const held = readFileSync(joinPath(root, 'index.html')); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; });
    return { response: new Response(index, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }) };
  } catch (error) {
    return refused(404, {
      message: `${import.meta.filename}:171: no file answers "${pathname}" and the app folder ${JSON.stringify(appFolder)} holds no index.html: the app's built files were expected there (${(error as Error).message})`,
    });
  }
}

/** The address prefixes the app itself answers: the knowledge wiki's pages, and the front door. */
const APP_ROUTE_PREFIXES = wikiPageAddresses();

/** Whether the fallback to index.html may answer this path: only the app's own routes. */
function isAppRoute(pathname: string): boolean {
  return isWikiPagePath(pathname);
}
