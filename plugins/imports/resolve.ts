/**
 * The repository's own module resolution, through the TypeScript compiler's API (decision 0035, item 15; task
 * madarch-o0eq.6, madarch-imports-ts-compiler-api-iqwdq): a specifier is resolved against the files the graph holds,
 * with the rules the compiler uses — `extends` as a string or as an array, `baseUrl`, `paths`, `moduleResolution`, a
 * `.js` specifier naming the `.ts` source, a folder's `package.json` entry before its `index`, and the package a bare
 * name stands for. Nothing here reads a disk and nothing here restates a rule of the compiler: the host the compiler
 * asks answers from the pinned file map, the paths the graph lists and the texts the fill read, and the compiler's
 * answer is translated back into this plugin's `Resolution`.
 *
 * The view is deliberately incomplete, and these are its edges. The map holds no disk, so a tsconfig or a
 * `package.json` the pinned files do not carry contributes nothing: an `extends` to such a config is a miss and the
 * options it would state are absent, and a folder whose manifest is absent states no entry. The compiler's `fileNames`
 * are not this plugin's input — the reader walks the graph's own files — so the host answers no directory listing and
 * a config's `include` states nothing here. A candidate the compiler asks for and the map lacks is a miss: a relative
 * specifier that names no pinned file answers `none` with the path it wrote, so the caller can record the unresolved
 * reference where the import stands, and a bare name the pinned files do not answer is the package it names.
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
 * The host the compiler asks, answered from the pinned map alone: a path outside the repository never exists, a
 * directory stands unless the map holds a file there, and the options a config states are read from its pinned text.
 * A text the map lacks is a path the compiler would read, so the map is asked about it — the discovering pass records
 * it there, and the caller then asks the graph for that exact file and resolves again with it. The repository root
 * itself is a folder and no file of the graph, so it is never put to the map.
 */
function hostOf(pinned: PinnedFiles, unreadable: (diagnostic: ts.Diagnostic) => void): ts.ParseConfigFileHost {
  return {
    fileExists: (file) => {
      const path = repositoryPathOf(file);
      return path === undefined || path === '' ? false : pinned.known.has(path);
    },
    readFile: (file) => {
      const path = repositoryPathOf(file);
      if (path === undefined) return undefined;
      const text = pinned.texts.get(path);
      if (text === undefined) {
        if (path !== '') pinned.known.has(path);
        return undefined;
      }
      return text;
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

/** The options one tsconfig states, as the compiler reads them: every `extends` of the chain (a string or an array) merged. */
function readConfig(path: string, pinned: PinnedFiles): Tsconfig | undefined {
  if (!pinned.texts.has(path)) return undefined;
  const parsed = ts.getParsedCommandLineOfConfigFile(compilerPathOf(path), {}, hostOf(pinned, () => {}));
  // A config the compiler cannot read at all states no option: the relative rules still answer, and nothing is guessed.
  return parsed === undefined ? undefined : { dir: folderOf(path), options: parsed.options };
}

/**
 * Every tsconfig the repository holds, by its path, read once with the compiler: an inheriting config's options are
 * already the ones it inherits, so a file's own config (`tsconfigFor`) needs no further walk. The map is one
 * repository's cache of parsed configs, and the reader asks it once per repository, never once per file.
 */
export function readTsconfigs(files: readonly string[], texts: ReadonlyMap<string, string>): Map<string, Tsconfig> {
  const configs = new Map<string, Tsconfig>();
  const pinned: PinnedFiles = { known: new Set(files), texts };
  for (const path of [...files].filter((one) => one === 'tsconfig.json' || one.endsWith('/tsconfig.json')).sort()) {
    const config = readConfig(path, pinned);
    if (config !== undefined) configs.set(path, config);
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

/**
 * The compiler's answer for one (config, importing folder, specifier), asked once per (configs, file map) — a package
 * named by a thousand files is resolved once, and a discovering pass and the pass that answers keep their own maps, so
 * a file the graph was asked for afterwards is never hidden behind an answer given before it arrived.
 */
function resolveOnce(fromPath: string, specifier: string, files: FileLookup, texts: ReadonlyMap<string, string>, configs: ReadonlyMap<string, Tsconfig>): Resolution {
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
  const key = `${config?.dir ?? ''}\u0000${folderOf(fromPath)}\u0000${specifier}`;
  const known = answers.get(key);
  if (known !== undefined) return known;
  const answer = compilerAnswer(fromPath, specifier, files, texts, config);
  answers.set(key, answer);
  return answer;
}

/** Where the compiler sends one specifier from one file, translated into this plugin's `Resolution`. */
function compilerAnswer(fromPath: string, specifier: string, files: FileLookup, texts: ReadonlyMap<string, string>, config: Tsconfig | undefined): Resolution {
  // A specifier written from the repository's root is a path of the repository: the compiler sees it at the root it
  // resolves in, and its `.js`-to-`.ts` and `index` rules answer it like any other path.
  const written = specifier.startsWith('/') ? `${COMPILER_ROOT}${specifier}` : specifier;
  const host = hostOf({ known: files, texts }, () => {});
  const resolved = ts.resolveModuleName(written, compilerPathOf(fromPath), optionsOf(config), host).resolvedModule;
  if (resolved !== undefined) {
    const path = repositoryPathOf(resolved.resolvedFileName);
    if (path !== undefined) return { kind: 'file', path };
  }
  if (isRelativeSpecifier(specifier)) {
    const base = specifier.startsWith('/') ? specifier.slice(1) : `${folderOf(fromPath)}/${specifier}`;
    return { kind: 'none', path: normalizePath(base) };
  }
  return { kind: 'package', name: packageNameOf(specifier) };
}

/**
 * Where one specifier leads, read by the compiler over the pinned files: a relative path against the importing file's
 * folder, then the tsconfig nearest it, then the package the specifier names. A relative specifier no pinned file
 * answers states the path it names, so the caller can record the unresolved reference where the import stands.
 */
export function resolveSpecifier(fromPath: string, specifier: string, files: FileLookup, texts: ReadonlyMap<string, string>, configs: ReadonlyMap<string, Tsconfig>): Resolution {
  return resolveOnce(fromPath, specifier, files, texts, configs);
}
