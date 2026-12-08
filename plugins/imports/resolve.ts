/**
 * The repository's own module resolution, through the TypeScript compiler's API (decision 0035, item 15; task
 * madarch-o0eq.6, madarch-imports-ts-compiler-api-iqwdq): a specifier is resolved against the files the graph holds,
 * with the rules the compiler uses — `extends` as a string or as an array, `baseUrl`, `paths`, `moduleResolution`, a
 * `.js` specifier naming the `.ts` source, a folder's `package.json` entry before its `index`, and the package a bare
 * name stands for. Nothing here reads a disk and nothing here restates a rule of the compiler: the host the compiler
 * asks answers from the pinned file map, the paths the graph lists and the texts the fill read, and the compiler's
 * answer is translated back into this plugin's `Resolution`.
 *
 * The view is deliberately incomplete, and these are its edges. The map holds no disk: the texts it holds are the ones
 * the fill read, and a config the compiler asks for and that set lacks — the base of an `extends` under another name,
 * say — is fetched through the pinned blobs by the caller's loader, so an `extends` chain is the compiler's and not a
 * guess from the files the reader happened to read. A `package.json` or a tsconfig the graph does not hold contributes
 * nothing, and a folder whose manifest is absent states no entry. The compiler's `fileNames` are not this plugin's
 * input — the reader walks the graph's own files — so the host answers no directory listing and a config's `include`
 * states nothing here. A candidate the compiler asks for and the map lacks is a miss: a relative specifier that names
 * no pinned file answers `none` with the path it wrote, so the caller can record the unresolved reference where the
 * import stands, and a bare name the pinned files do not answer is the package it names.
 *
 * A specifier is read in the mode the place it is written in has (`ResolutionMode`), because `moduleResolution:
 * node16/nodeNext` answers differently for an ECMAScript module and a CommonJS one — the ECMAScript file needs the
 * extension it imports at run time, the CommonJS one resolves an extensionless path. The mode is part of a cached
 * answer's identity: one mode never answers for the other.
 */
import ts from 'typescript-api';

/** The extensions the reader parses: a file with another extension states no import this plugin reads. */
export const SOURCE_EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/**
 * The one folder the compiler's file system stands in: the repository's root. The compiler resolves inside it only, and
 * every path it answers is translated back to a repository-relative one; a path that leaves it names no file of the
 * repository.
 */
const COMPILER_ROOT = '/repository';

/**
 * The options the plugin states where a config states neither `module` nor `moduleResolution`: the resolution its files
 * are written for. ECMAScript modules with the bundler rules answer the `.js` specifier of a `.ts` source and an
 * extensionless one alike, and a config that names either option keeps the kind the compiler derives for it.
 */
const DEFAULT_OPTIONS: ts.CompilerOptions = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };

/**
 * The paths a resolution may see: the graph's file list, or — in the pass that discovers which files the import targets
 * need — a probe that records every path the resolution asks for and holds none of them (madarch-o0eq.6).
 */
export type FileLookup = Pick<ReadonlySet<string>, 'has'>;

/** The tsconfig nearest a file, as the compiler read it. */
export interface Tsconfig {
  /** The folder the config stands in, repository-relative and without a trailing slash; the repository root is ''. */
  readonly dir: string;
  /** The options the compiler computed: `extends` merged, `baseUrl` and `paths` anchored where the compiler puts them. */
  readonly options: ts.CompilerOptions;
}

/** Where a specifier leads: a file of the repository, a package outside it, or the file path a relative one names and no vertex holds. */
export type Resolution =
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'package'; readonly name: string }
  | { readonly kind: 'none'; readonly path: string };

/** The folder of a path, with the repository root as ''. */
export function folderOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut < 0 ? '' : path.slice(0, cut);
}

/** A repository-relative path with `.` and `..` folded; a `..` that leaves the repository stays, so it is never hidden. */
export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
      else parts.push('..');
    } else parts.push(part);
  }
  return parts.join('/');
}

/** The extension of a path's last segment, or '' when it has none. */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const cut = name.lastIndexOf('.');
  return cut <= 0 ? '' : name.slice(cut);
}

/** The source extension of a path, or undefined when the path is not a TypeScript or JavaScript source. */
export function sourceExtensionOf(path: string): string | undefined {
  const extension = extensionOf(path);
  return SOURCE_EXTENSIONS.includes(extension) ? extension : undefined;
}

/** The package a specifier names, as its ecosystem writes it: `@scope/pkg` of `@scope/pkg/sub`, `node:fs` of itself. */
export function packageNameOf(specifier: string): string {
  if (specifier.startsWith('node:')) return specifier;
  const parts = specifier.split('/');
  if (specifier.startsWith('@') && parts.length >= 2) return parts.slice(0, 2).join('/');
  return parts[0] ?? specifier;
}

/** Whether a specifier is written as a path of the repository rather than as a package. */
export function isRelativeSpecifier(specifier: string): boolean {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/');
}

/**
 * The mode a specifier is read in: the one TypeScript's `ResolutionMode` names, as the place it is written in has it —
 * an ECMAScript module or a CommonJS one.
 */
export type ResolutionMode = 'esm' | 'commonjs';

/**
 * The mode TypeScript reads a file's own import declarations in when `moduleResolution` is `node16`/`nodeNext`: the
 * format the file is emitted as, which its extension states and, for the extensions that state none (`.ts`, `.tsx`,
 * `.js`, `.jsx`), the nearest `package.json`'s `type`. A manifest the pinned texts do not carry states nothing, so the
 * file is CommonJS, as Node and the compiler read a package that states no type.
 */
export function impliedModeOf(path: string, texts: ReadonlyMap<string, string>): ResolutionMode {
  const extension = extensionOf(path);
  if (extension === '.mts' || extension === '.mjs') return 'esm';
  if (extension === '.cts' || extension === '.cjs') return 'commonjs';
  for (let dir = folderOf(path); ; dir = folderOf(dir)) {
    const text = texts.get(dir === '' ? 'package.json' : `${dir}/package.json`);
    if (text !== undefined) {
      try {
        const body = JSON.parse(text) as { type?: unknown };
        return body.type === 'module' ? 'esm' : 'commonjs';
      } catch {
        return 'commonjs';
      }
    }
    if (dir === '') return 'commonjs';
  }
}

/** Where a repository-relative path stands in the compiler's file system. */
function compilerPathOf(path: string): string {
  return path === '' ? COMPILER_ROOT : `${COMPILER_ROOT}/${path}`;
}

/** The repository-relative path a compiler path names, or undefined when it leaves the repository. */
function repositoryPathOf(path: string): string | undefined {
  const normalized = normalizePath(path);
  const root = COMPILER_ROOT.slice(1);
  if (normalized === root) return '';
  return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : undefined;
}

/** The pinned view of one repository: the paths the graph lists, and the texts of the files the fill read. */
interface PinnedFiles {
  readonly known: FileLookup;
  readonly texts: ReadonlyMap<string, string>;
}

/**
 * What a host does with a path the pinned map cannot answer: the discovering pass records it in its probe, and a config
 * read names it so the caller can fetch that text from the graph's own blob.
 */
type Missing = (path: string) => void;

/**
 * The host the compiler asks, answered from the pinned map alone: a path outside the repository never exists, a
 * directory stands unless the map holds a file there, and the options a config states are read from its pinned text.
 * A text the map lacks is a path the compiler would read, so the map is asked about it and `missing` hears it — the
 * discovering pass records it in its probe, and the config read collects it for the caller to fetch. The repository
 * root itself is a folder and no file of the graph, so it is never put to the map.
 */
function hostOf(pinned: PinnedFiles, unreadable: (diagnostic: ts.Diagnostic) => void, missing: Missing = () => {}): ts.ParseConfigFileHost {
  /** Asks the map about a path whose answer nobody reads: a probe records it, a plain list only answers. */
  const note = (path: string): void => {
    pinned.known.has(path);
  };
  return {
    fileExists: (file) => {
      const path = repositoryPathOf(file);
      return path === undefined || path === '' ? false : pinned.known.has(path);
    },
    readFile: (file) => {
      const path = repositoryPathOf(file);
      if (path === undefined || path === '') return undefined;
      const text = pinned.texts.get(path);
      if (text !== undefined) return text;
      // The file stands and its text is not in the map: the caller can fetch it, and the probe records it as a candidate.
      note(path);
      missing(path);
      return undefined;
    },
    directoryExists: (folder) => {
      const path = repositoryPathOf(folder);
      if (path === undefined) return false;
      return path === '' || !pinned.known.has(path);
    },
    useCaseSensitiveFileNames: true,
    getCurrentDirectory: () => COMPILER_ROOT,
    readDirectory: () => [],
    onUnRecoverableConfigFileDiagnostic: unreadable,
  };
}

/** The text of a file the pinned set could not answer: the caller fetches it from the graph, by its blob. */
export type TextLoader = (paths: readonly string[]) => Promise<ReadonlyMap<string, string>>;

/**
 * The options one resolution runs with: the config's, with the two the plugin states itself — it reads the JavaScript
 * sources beside the TypeScript ones and the JSON modules they import, whatever the repository's own build does. A
 * config that states neither `module` nor `moduleResolution` gets the plugin's default, and one that states `module`
 * alone gets the kind the compiler derives from it.
 */
function optionsOf(config: Tsconfig | undefined): ts.CompilerOptions {
  const stated = config?.options ?? {};
  const defaults = stated.module === undefined && stated.moduleResolution === undefined ? DEFAULT_OPTIONS : {};
  return { ...defaults, ...stated, allowJs: true, resolveJsonModule: true };
}

/**
 * The options one tsconfig states, as the compiler reads them: every `extends` of the chain (a string or an array)
 * merged. A text the map lacks is named in `missing`, so the caller can fetch it and read the config again.
 */
function readConfig(path: string, pinned: PinnedFiles, missing: Set<string>): Tsconfig | undefined {
  if (!pinned.texts.has(path)) return undefined;
  const parsed = ts.getParsedCommandLineOfConfigFile(compilerPathOf(path), {}, hostOf(pinned, () => {}, (unread) => { missing.add(unread); }));
  // A config the compiler cannot read at all states no option: the relative rules still answer, and nothing is guessed.
  return parsed === undefined ? undefined : { dir: folderOf(path), options: parsed.options };
}

/**
 * Every tsconfig the repository holds, by its path, read once with the compiler: an inheriting config's options are
 * already the ones it inherits, so a file's own config (`tsconfigFor`) needs no further walk. The map is one
 * repository's cache of parsed configs, and the reader asks it once per repository, never once per file.
 *
 * A config the compiler asks for and the pinned texts lack — a base named by `extends` that is not one of the
 * `tsconfig*.json` files the reader read up front — is fetched through `load` and the configs are read again, so the
 * chain is the compiler's answer rather than the reader's guess about which files matter. One round costs one config
 * of the chain, and the loop stops when the loader brings nothing new.
 */
export async function readTsconfigs(files: readonly string[], texts: ReadonlyMap<string, string>, load?: TextLoader): Promise<Map<string, Tsconfig>> {
  const roots = [...files].filter((one) => one === 'tsconfig.json' || one.endsWith('/tsconfig.json')).sort();
  const known = new Set(files);
  let held = new Map(texts);
  let configs = new Map<string, Tsconfig>();
  // Eight rounds outrun any chain a repository writes; the bound is a guard, not a rule.
  for (let round = 0; round < 8; round += 1) {
    const missing = new Set<string>();
    configs = new Map<string, Tsconfig>();
    for (const path of roots) {
      const config = readConfig(path, { known, texts: held }, missing);
      if (config !== undefined) configs.set(path, config);
    }
    if (load === undefined || missing.size === 0) return configs;
    const loaded = await load([...missing].sort());
    let grew = false;
    for (const [path, text] of loaded) {
      if (held.has(path)) continue;
      held.set(path, text);
      grew = true;
    }
    if (!grew) return configs;
  }
  return configs;
}

/** The tsconfig nearest a file: the config in its folder or the closest one above it. */
export function tsconfigFor(path: string, configs: ReadonlyMap<string, Tsconfig>): Tsconfig | undefined {
  let dir = folderOf(path);
  for (;;) {
    const config = configs.get(dir === '' ? 'tsconfig.json' : `${dir}/tsconfig.json`);
    if (config !== undefined) return config;
    if (dir === '') return undefined;
    dir = folderOf(dir);
  }
}

/** The answers one run has already been given, by the configs it read and then by the file map it asked over. */
const ANSWERS = new WeakMap<ReadonlyMap<string, Tsconfig>, WeakMap<FileLookup, Map<string, Resolution>>>();

/** The repository path a relative specifier is written against; undefined for a bare one, which names a package. */
function writtenPathOf(fromPath: string, specifier: string): string | undefined {
  if (!isRelativeSpecifier(specifier)) return undefined;
  return normalizePath(specifier.startsWith('/') ? specifier.slice(1) : `${folderOf(fromPath)}/${specifier}`);
}

/** Whether the written path leaves the repository: it climbs above the root and never comes back to it. */
function leavesRepository(path: string): boolean {
  return path === '..' || path.startsWith('../');
}

/**
 * The compiler's answer for one (config, importing folder, mode, specifier), asked once per (configs, file map) — a
 * package named by a thousand files is resolved once, and a discovering pass and the pass that answers keep their own
 * maps, so a file the graph was asked for afterwards is never hidden behind an answer given before it arrived. The
 * mode is part of the key: an ECMAScript place and a CommonJS one ask different questions of the same specifier.
 */
function resolveOnce(fromPath: string, specifier: string, files: FileLookup, texts: ReadonlyMap<string, string>, configs: ReadonlyMap<string, Tsconfig>, mode: ResolutionMode): Resolution {
  let byFiles = ANSWERS.get(configs);
  if (byFiles === undefined) {
    byFiles = new WeakMap();
    ANSWERS.set(configs, byFiles);
  }
  let answers = byFiles.get(files);
  if (answers === undefined) {
    answers = new Map();
    byFiles.set(files, answers);
  }
  const config = tsconfigFor(fromPath, configs);
  const key = `${config?.dir ?? ''}\u0000${folderOf(fromPath)}\u0000${mode}\u0000${specifier}`;
  const known = answers.get(key);
  if (known !== undefined) return known;
  const answer = compilerAnswer(fromPath, specifier, files, texts, config, mode);
  answers.set(key, answer);
  return answer;
}

/** Where the compiler sends one specifier from one file, translated into this plugin's `Resolution`. */
function compilerAnswer(fromPath: string, specifier: string, files: FileLookup, texts: ReadonlyMap<string, string>, config: Tsconfig | undefined, mode: ResolutionMode): Resolution {
  const writtenPath = writtenPathOf(fromPath, specifier);
  // A path that climbs out of the repository is answered here, before the compiler sees it: the root the compiler
  // resolves in is a folder name like any other, and folding `..` through it would walk back inside the repository.
  if (writtenPath !== undefined && leavesRepository(writtenPath)) return { kind: 'none', path: writtenPath };
  // A specifier written from the repository's root is a path of the repository: the compiler sees it at the root it
  // resolves in, and its `.js`-to-`.ts` and `index` rules answer it like any other path.
  const written = specifier.startsWith('/') ? `${COMPILER_ROOT}${specifier}` : specifier;
  const host = hostOf({ known: files, texts }, () => {});
  const resolutionMode = mode === 'commonjs' ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext;
  const resolved = ts.resolveModuleName(written, compilerPathOf(fromPath), optionsOf(config), host, undefined, undefined, resolutionMode).resolvedModule;
  if (resolved !== undefined) {
    const path = repositoryPathOf(resolved.resolvedFileName);
    if (path !== undefined) return { kind: 'file', path };
  }
  if (writtenPath !== undefined) return { kind: 'none', path: writtenPath };
  return { kind: 'package', name: packageNameOf(specifier) };
}

/**
 * Where one specifier leads, read by the compiler over the pinned files: a relative path against the importing file's
 * folder, then the tsconfig nearest it, then the package the specifier names. `mode` is the mode of the place the
 * specifier is written in (`impliedModeOf`, and CommonJS for `require`), because a `node16`/`nodeNext` resolution
 * answers differently for each. A relative specifier no pinned file answers states the path it names, so the caller
 * can record the unresolved reference where the import stands.
 */
export function resolveSpecifier(fromPath: string, specifier: string, files: FileLookup, texts: ReadonlyMap<string, string>, configs: ReadonlyMap<string, Tsconfig>, mode: ResolutionMode): Resolution {
  return resolveOnce(fromPath, specifier, files, texts, configs, mode);
}
