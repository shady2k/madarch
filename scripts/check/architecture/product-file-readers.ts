/** The compiler resolves aliases, member symbols and product path constants at the manifest publication boundary. */
import ts from 'typescript-api';
import { posix, relative, resolve } from 'node:path';
import { moduleSet } from './sources.js';
import { orderedViolations, type ArchitectureViolation } from './violation.js';

const READERS: Readonly<Record<string, readonly string[]>> = {
  'src/graph/manifest-publication.ts': ['validateProductManifests', 'publishValidatedManifests'],
  'src/product/manifest.ts': ['parseManifest', 'readManifestText', 'readProduct', 'productFromManifestText', 'productEntityOf', 'repositoryDeclarationLine', 'updateProductCatalogue', 'repositoryAdditionConflict', 'workspaceOwnsCheckout', 'prepareWorkspaceRename', 'prepareWorkspaceRepositoryAddition', 'bootstrapProduct', 'existingStarterCatalogue'],
  'src/product/manifest/kinds.ts': ['readKinds', 'readKindsFrom', 'readKindsFolderFrom', 'parseKinds', 'writeCatalogueLanguage', 'declarationText', 'declarationContent'],
  'src/product/manifest/catalog-yaml.ts': ['parseCatalogYaml'],
  'src/product/manifest/workflows.ts': ['parseWorkflows', 'readWorkflowsFrom'],
  'src/product/manifest/fill-config.ts': ['parseFillStageConfiguration'],
  'src/plugin/product-files.ts': ['workingTreeFiles', 'has', 'text', 'size', 'filesBelow', 'filesIn', 'paths', 'ensure'],
  'src/plugin/manifest-source.ts': ['pluginDeclarationFindings'],
  'src/plugin/lock.ts': ['parsePluginLock'],
  'src/plugin/repository-snapshot.ts': ['readText', 'readTexts'],
};
type PathDeclaration = { file: string; name: string; tree?: boolean };
const PATH_DECLARATIONS: readonly PathDeclaration[] = [
  { file: 'src/product/manifest.ts', name: 'MANIFEST_FILE' },
  { file: 'src/product/manifest/kinds.ts', name: 'KINDS_FILE' },
  { file: 'src/product/manifest/kinds.ts', name: 'KINDS_FOLDER', tree: true },
  { file: 'src/product/manifest/kinds.ts', name: 'LEGACY_KINDS_FILE' },
  { file: 'src/product/manifest/paths.ts', name: 'WORKFLOWS_FILE' },
  { file: 'src/product/manifest/paths.ts', name: 'PRODUCT_TEMPLATES_FOLDER', tree: true },
  { file: 'src/plugin/lock.ts', name: 'PLUGINS_LOCK_FILE' },
];
const RAW_MECHANISM: Readonly<Record<string, string>> = {
  'src/graph/manifest-publication.ts': 'Validates and publishes product declarations.',
  'src/product/manifest.ts': 'Parses the workspace, resolves bootstrap identity and owns manifest edits.',
  'src/product/manifest/kinds.ts': 'Reads and validates the catalogue, kind files and attached declarations.',
  'src/product/manifest/catalog-yaml.ts': 'Decodes catalogue YAML supplied by the manifest mechanism and bundled assets.',
  'src/product/manifest/workflows.ts': 'Parses and validates workflow declarations.',
  'src/product/manifest/fill-config.ts': 'Parses stage overrides before they are published.',
  'src/plugin/manifest-source.ts': 'Checks plugin declarations while validating the product publication.',
  'src/plugin/product-files.ts': 'Supplies bytes and directory entries to the publisher.',
  'src/plugin/lock.ts': 'Validates the lock that the publisher retains.',
  'src/plugin/repository-snapshot.ts': 'Reads pinned Git objects for plugin source checkouts.',
  'src/page-contract/template.ts': 'Parses template bodies for publication and for the published page contract.',
};
type Allowance = { file: string; methods: readonly string[]; surfaces: readonly string[]; reason: string; path?: string };
const ALLOWANCES: readonly Allowance[] = [
  { file: 'src/product/lifecycle.ts', methods: ['renameProduct'], surfaces: ['prepareWorkspaceRename'],
    reason: 'Authors a workspace rename with rollback.' },
  { file: 'src/product/lifecycle.ts', methods: ['addCodeRepository'], surfaces: ['prepareWorkspaceRepositoryAddition'],
    reason: 'Authors a linked repository declaration.' },
  { file: 'src/product/lifecycle.ts', methods: ['addCodeRepository', 'repoAddLife'], surfaces: ['repositoryAdditionConflict'],
    reason: 'Checks the destination of a requested workspace edit.' },
  { file: 'src/product/lifecycle.ts', methods: ['initLife'], surfaces: ['workspaceOwnsCheckout'],
    reason: 'Checks checkout ownership before explicit initialization.' },
  { file: 'src/product/lifecycle.ts', methods: ['bootstrapLife', 'cloneLife'], surfaces: ['bootstrapProduct'],
    reason: 'Provisions checkouts in an explicit workspace authoring operation.' },
  { file: 'src/product/lifecycle.ts', methods: ['catalogueUpdateCommand'], surfaces: ['updateProductCatalogue'],
    reason: 'Authors an explicit catalogue update.' },
  { file: 'src/knowledge/seed.ts', methods: ['seedStarterSet'], surfaces: ['existingStarterCatalogue'],
    reason: 'Checks the destination of a requested starter catalogue write.' },
  { file: 'src/plugin/authored-import-source.ts', methods: ['readImportedMarkdown'], surfaces: ['parser-call:yaml:parseDocument'],
    reason: 'Parses Markdown front matter supplied by an authored document.' },
  { file: 'src/plugin/closure.ts', methods: ['pluginManifestLine'], surfaces: ['parser-call:yaml:parseDocument'],
    reason: 'Reports a line in a plugin JSON declaration after JSON validation.' },
  { file: 'src/knowledge/catalog-assets.ts', methods: ['embeddedCatalogueValue'], surfaces: ['parseCatalogYaml'],
    reason: 'Parses only built-in, embedded catalogue assets.' },
  { file: 'src/product-wiki/manifestless.ts', methods: ['isExistingDirectoryWithoutManifest'], surfaces: ['filesystem:lstatSync'], path: 'MANIFEST_FILE',
    reason: 'Classifies a wiki-only directory using its manifest directory entry.' },
  { file: 'src/product/manifest-watch.ts', methods: ['refresh'], surfaces: ['validateProductManifests'],
    reason: 'Triggers the publisher after edits.' },
  { file: 'src/product/daemon.ts', methods: ['serveDaemon'], surfaces: ['validateProductManifests'],
    reason: 'Triggers the initial daemon publication.' },
  { file: 'src/product/daemon-fills.ts', methods: ['publishManifests'], surfaces: ['publishValidatedManifests'],
    reason: 'Applies the validated publication in the daemon store.' },
  { file: 'src/knowledge/product.ts', methods: ['open', 'reset'], surfaces: ['validateProductManifests', 'publishValidatedManifests'],
    reason: 'Publishes when initializing or resetting a standalone store.' },
  { file: 'src/knowledge/product.ts', methods: ['localStatus'], surfaces: ['filesystem:existsSync'], path: 'KINDS_FILE',
    reason: 'Reports the catalogue file as a local status diagnostic.' },
  { file: 'src/server/http.ts', methods: ['manifestStampOf'], surfaces: ['filesystem:statSync'], path: 'MANIFEST_FILE',
    reason: 'Invalidates a cached product entry when its workspace file timestamp changes.' },
  { file: 'src/product/identity.ts', methods: ['fillFolderIdentity'], surfaces: ['filesystem:existsSync'], path: 'MANIFEST_FILE',
    reason: 'Identifies a product checkout before publication without granting repository access.' },
  { file: 'src/product/store.ts', methods: ['productStoreFolder'], surfaces: ['filesystem:existsSync'], path: 'MANIFEST_FILE',
    reason: 'Locates a store from bootstrap identity without granting repository access.' },
  { file: 'src/product/list.ts', methods: ['listProducts'], surfaces: ['filesystem:statSync'], path: 'MANIFEST_FILE',
    reason: 'Discovers candidates for bootstrap identity without granting repository access.' },
];
const PARSER_PACKAGES = new Set(['yaml', 'remark-parse', 'remark-gfm', 'unified', 'protobufjs', 'web-tree-sitter']);
const PARSER_CALLS = new Set(['parse', 'parseDocument', 'parseAllDocuments', 'parseSync']);
const FS_READS = new Set(['readFile', 'readFileSync', 'createReadStream', 'open', 'openSync']);
const FS_PROBES = new Set(['existsSync', 'statSync', 'lstatSync', 'stat', 'lstat']);
const PRODUCT_ROOTS = new Set(['productFolder', 'productRoot', 'productDirectory']);
const PRODUCT_IDENTITIES = new Set(['ProductIdentity', 'ProductLocation', 'Product']);

function declarationsIn(source: ts.SourceFile): Map<string, ts.Node[]> {
  const found = new Map<string, ts.Node[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isMethodSignature(node) || ts.isPropertySignature(node)) {
      if (node.name && ts.isIdentifier(node.name)) {
        const name = node.name.text;
        found.set(name, [...(found.get(name) ?? []), node]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function readCatalogue(root: string, program: ts.Program) {
  const checker = program.getTypeChecker();
  const named = new Map<string, Map<string, ts.Node[]>>();
  const declarations = (file: string): Map<string, ts.Node[]> => {
    const held = named.get(file);
    if (held !== undefined) return held;
    const source = program.getSourceFile(resolve(root, file));
    if (source === undefined) throw new Error(resolve(root, file) + ':1: product-file-readers catalogue file does not resolve');
    const loaded = declarationsIn(source);
    named.set(file, loaded);
    return loaded;
  };
  for (const [file, symbols] of Object.entries(READERS)) {
    declarations(file);
    const source = program.getSourceFile(resolve(root, file))!;
    const module = checker.getSymbolAtLocation(source);
    const exports = module === undefined ? [] : checker.getExportsOfModule(module);
    for (const name of symbols) {
      const exposed = exports.some(symbol => symbol.name === name || symbol.declarations?.some(node =>
        (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) && node.members.some(member =>
          member.name !== undefined && ts.isIdentifier(member.name) && member.name.text === name
          && !(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)))));
      if (!exposed) throw new Error(resolve(root, file) + ':1: product-file-readers catalogue symbol is not exported: ' + name);
    }
  }
  for (const file of Object.keys(RAW_MECHANISM)) declarations(file);
  for (const allowance of ALLOWANCES) {
    const declared = declarations(allowance.file);
    for (const name of allowance.methods) {
      if (!declared.has(name)) throw new Error(resolve(root, allowance.file) + ':1: product-file-readers allowance scope does not resolve: ' + name);
    }
  }
  const pathNames = new Map<string, string>();
  const paths = new Set(['docs', 'README.md']);
  const trees = new Set(['docs']);
  for (const entry of PATH_DECLARATIONS) {
    const declaration = declarations(entry.file).get(entry.name)?.find(ts.isVariableDeclaration);
    const value = declaration?.initializer;
    if (value === undefined || !ts.isStringLiteralLike(value)) {
      throw new Error(resolve(root, entry.file) + ':1: product-file-readers path constant does not resolve to a literal: ' + entry.name);
    }
    paths.add(value.text);
    pathNames.set(entry.name, value.text);
    if (entry.tree) trees.add(value.text);
  }
  return { paths, trees, pathNames };
}

function scopeName(node: ts.Node): string | undefined {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    const namedFunction: ts.DeclarationName | undefined = ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current) ? current.name : undefined;
    const functionBinding = ts.isVariableDeclaration(current) && current.initializer !== undefined
      && (ts.isArrowFunction(current.initializer) || ts.isFunctionExpression(current.initializer)) ? current.name : undefined;
    const name = namedFunction ?? functionBinding;
    if (name && ts.isIdentifier(name)) return name.text;
  }
  return undefined;
}

function allowed(file: string, node: ts.Node, surface: string, matchesPath: (name: string) => boolean): boolean {
  const imported = surface.startsWith('dependency:');
  const symbol = surface.startsWith('filesystem:') || surface.startsWith('parser-call:') ? surface : surface.slice(surface.lastIndexOf(':') + 1);
  return ALLOWANCES.some(entry => entry.file === file && entry.surfaces.includes(symbol)
    && (entry.path === undefined || matchesPath(entry.path))
    && (imported || entry.methods.includes(scopeName(node) ?? '')));
}

/** Calls and value dependencies are both checked; a type-only import carries no reader. */
export function productFileReaderViolations(root: string): ArchitectureViolation[] {
  const files = moduleSet(root, ['src']).modules;
  const program = ts.createProgram(files.map((file) => resolve(root, file)), {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true,
    allowJs: true, noEmit: true, types: [],
  });
  const checker = program.getTypeChecker();
  const catalogue = readCatalogue(root, program);
  const found = new Map<string, ArchitectureViolation>();
  const pathOf = (source: ts.SourceFile): string => relative(root, source.fileName).split('\\').join('/');
  const unalias = (symbol: ts.Symbol | undefined): ts.Symbol | undefined => {
    const seen = new Set<ts.Symbol>();
    while (symbol && symbol.flags & ts.SymbolFlags.Alias && !seen.has(symbol)) {
      seen.add(symbol); symbol = checker.getAliasedSymbol(symbol);
    }
    return symbol;
  };
  const origin = (symbol: ts.Symbol | undefined): { file: string; name: string }[] => {
    const held = unalias(symbol);
    return (held?.declarations ?? []).map((decl) => ({file: pathOf(decl.getSourceFile()), name: held!.getName()}));
  };
  const catalogued = (symbol: ts.Symbol | undefined): string | undefined => {
    for (const item of origin(symbol)) {
      if (READERS[item.file]?.includes(item.name)) return `${item.file}:${item.name}`;
    }
    return undefined;
  };
  const packageOf = (symbol: ts.Symbol | undefined): string | undefined => {
    const held = unalias(symbol);
    for (const decl of held?.declarations ?? []) {
      const path = decl.getSourceFile().fileName.split('\\').join('/');
      const marker = '/node_modules/';
      const tail = path.slice(path.lastIndexOf(marker) + marker.length);
      if (path.includes(marker)) return tail.startsWith('@') ? tail.split('/').slice(0, 2).join('/') : tail.split('/')[0];
      // Node's ambient modules live together in @types/node; inspect the module declaration.
      for (let node: ts.Node | undefined = decl; node; node = node.parent) {
        if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) return node.name.text;
      }
    }
    return undefined;
  };
  const imported = (node: ts.Node): { module: string; name: string } | undefined => {
    const symbol = checker.getSymbolAtLocation(node);
    for (const decl of symbol?.declarations ?? []) {
      if (ts.isImportSpecifier(decl) || ts.isNamespaceImport(decl) || ts.isImportClause(decl)) {
        let parent: ts.Node | undefined = decl;
        while (parent && !ts.isImportDeclaration(parent)) parent = parent.parent;
        if (parent && ts.isImportDeclaration(parent) && ts.isStringLiteral(parent.moduleSpecifier)) {
          return { module: parent.moduleSpecifier.text, name: ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : '*' };
        }
      }
    }
    return undefined;
  };
  const valueAt = (expr: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr) || ts.isAwaitExpression(expr)) expr = expr.expression;
    return expr;
  };
  const initializer = (expression: ts.Expression): ts.Expression | undefined => {
    const decl = unalias(checker.getSymbolAtLocation(expression))?.valueDeclaration;
    return decl && (ts.isVariableDeclaration(decl) || ts.isPropertyAssignment(decl) || ts.isParameter(decl))
      ? decl.initializer : undefined;
  };
  const memberValue = (receiver: ts.Expression, name: string, seen = new Set<ts.Node>()): ts.Expression | undefined => {
    receiver = valueAt(receiver);
    if (seen.has(receiver)) return undefined;
    seen.add(receiver);
    if (ts.isObjectLiteralExpression(receiver)) {
      const member = receiver.properties.find(property => property.name && property.name.getText() === name);
      if (member && ts.isPropertyAssignment(member)) return member.initializer;
      if (member && ts.isShorthandPropertyAssignment(member)) return member.name;
    }
    const value = initializer(receiver);
    return value === undefined ? undefined : memberValue(value, name, seen);
  };
  const callees = (expr: ts.Expression, seen = new Set<ts.Node>()): ts.Expression[] => {
    expr = valueAt(expr);
    if (seen.has(expr)) return [];
    seen.add(expr);
    const value = ts.isPropertyAccessExpression(expr) ? memberValue(expr.expression, expr.name.text) : initializer(expr);
    return value === undefined ? [expr] : [expr, ...callees(value, seen)];
  };
  const literalSegment = (expr: ts.Expression, seen = new Set<ts.Node>()): string | undefined => {
    expr = valueAt(expr);
    if (seen.has(expr)) return undefined;
    seen.add(expr);
    if (ts.isStringLiteralLike(expr)) return expr.text;
    const value = initializer(ts.isPropertyAccessExpression(expr) ? expr.name : expr);
    return value === undefined ? undefined : literalSegment(value, seen);
  };

  const isCataloguePath = (word: string): boolean => {
    const path = word.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/^\//u, '').replace(/\/$/u, '');
    return catalogue.paths.has(path) || [...catalogue.trees].some(tree => path.startsWith(tree + '/'));
  };
  // A probe has to name a declaration; ordinary code repositories and .git probes are independent of this boundary.
  const productPath = (expr: ts.Expression, contentRead: boolean, seen = new Set<ts.Node>(), matches = isCataloguePath): boolean => {
    expr = valueAt(expr);
    if (seen.has(expr)) return false;
    seen.add(expr);
    if (ts.isStringLiteralLike(expr)) return matches(expr.text) || (contentRead && expr.text.startsWith('madarch/'));
    if (ts.isIdentifier(expr)) {
      const declarations = unalias(checker.getSymbolAtLocation(expr))?.declarations ?? [];
      return declarations.some(decl => {
        if (ts.isVariableDeclaration(decl) && decl.initializer) return productPath(decl.initializer, contentRead, seen, matches);
        if (ts.isParameter(decl) && (ts.isArrowFunction(decl.parent) || ts.isFunctionExpression(decl.parent))) {
          const call = decl.parent.parent;
          if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.arguments[0] === decl.parent
            && decl.parent.parameters[0] === decl
            && ['find', 'some', 'every', 'map', 'flatMap', 'filter', 'forEach'].includes(call.expression.name.text)) {
            return productPath(call.expression.expression, contentRead, seen, matches);
          }
        }
        return contentRead && ts.isParameter(decl) && ts.isIdentifier(decl.name) && PRODUCT_ROOTS.has(decl.name.text);
      });
    }
    if (ts.isPropertyAccessExpression(expr)) {
      const property = unalias(checker.getSymbolAtLocation(expr.name));
      const declaration = property?.valueDeclaration;
      if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
        return productPath(declaration.initializer, contentRead, seen, matches);
      }
      if (contentRead && expr.name.text === 'folder') {
        const receiver = checker.getTypeAtLocation(expr.expression);
        const type = receiver.aliasSymbol ?? receiver.getSymbol();
        if (type !== undefined && PRODUCT_IDENTITIES.has(type.getName())) return true;
        if (property?.declarations?.some(decl =>
          ts.isInterfaceDeclaration(decl.parent) && PRODUCT_IDENTITIES.has(decl.parent.name.text))) return true;
      }
      return productPath(expr.expression, contentRead, seen, matches);
    }
    if (ts.isArrayLiteralExpression(expr)) return expr.elements.some(element =>
      productPath(ts.isSpreadElement(element) ? element.expression : element, contentRead, seen, matches));
    if (ts.isCallExpression(expr)) {
      const callee = expr.expression;
      const binding = imported(ts.isPropertyAccessExpression(callee) ? callee.expression : callee);
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : binding?.name;
      if ((binding?.module === 'node:path' || binding?.module === 'path') && (name === 'join' || name === 'resolve')) {
        const literals = expr.arguments.map(arg => literalSegment(arg));
        const lastDynamic = literals.findLastIndex(segment => segment === undefined);
        const suffix = posix.join(...literals.slice(lastDynamic + 1) as string[]);
        // Run control is operational state under the private fill directory.
        if (suffix === '.madarch/fill/control.json') return false;
        for (let index = literals.length - 1; index > lastDynamic; index--) {
          if (matches(posix.join(...literals.slice(index) as string[]))) return true;
        }
      }
      return expr.arguments.some(arg => productPath(arg, contentRead, seen, matches));
    }
    if (ts.isTemplateExpression(expr)) return matches(expr.head.text)
      || expr.templateSpans.some(span => productPath(span.expression, contentRead, seen, matches) || matches(span.literal.text));
    if (ts.isBinaryExpression(expr)) return productPath(expr.left, contentRead, seen, matches) || productPath(expr.right, contentRead, seen, matches);
    return false;
  };
  const textCallee = (expr: ts.Expression): string | undefined => {
    for (const callee of callees(expr)) {
      const symbol = ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
        ? checker.getTypeAtLocation(callee.expression).getProperty(callee.argumentExpression.text)
        : checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
      const direct = catalogued(symbol);
      if (direct) return direct;
    }
    return undefined;
  };
  const executes = (expression: ts.Expression, seen = new Set<ts.Symbol>()): boolean => {
    expression = valueAt(expression);
    const leaf = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
    const symbol = unalias(checker.getSymbolAtLocation(leaf));
    const binding = imported(leaf) ?? (ts.isPropertyAccessExpression(expression) ? imported(expression.expression) : undefined);
    if (binding?.module === 'node:child_process' || binding?.module === 'child_process') return true;
    if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === 'Bun' && ['spawn', 'spawnSync'].includes(expression.name.text)) return true;
    if (!symbol || seen.has(symbol)) return false;
    seen.add(symbol);
    let execution = false;
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && executes(node.expression, seen)) execution = true;
      // promisify(execFile) is the common command runner's initializer.
      if (ts.isIdentifier(node) && imported(node)?.module === 'node:child_process') execution = true;
      ts.forEachChild(node, walk);
    };
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isFunctionDeclaration(declaration) && declaration.body) walk(declaration.body);
      if (ts.isVariableDeclaration(declaration) && declaration.initializer) walk(declaration.initializer);
    }
    return execution;
  };
  for (const file of files) {
    const source = program.getSourceFile(resolve(root, file));
    if (!source) throw new Error(`${resolve(root, file)}:1: TypeScript did not load the module`);
    const diagnostics = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
    if (diagnostics.length) {
      const diagnostic = diagnostics[0]!;
      throw new Error(`${resolve(root, file)}:${source.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
    }
    if (RAW_MECHANISM[file] !== undefined) continue;
    const record = (node: ts.Node, surface: string): void => {
      if (allowed(file, node, surface, name => {
        const input = ts.isCallExpression(node) ? node.arguments[0] : undefined;
        const path = catalogue.pathNames.get(name);
        return input !== undefined && path !== undefined && productPath(input, false, new Set(), word => word === path);
      })) return;
      const symbol = surface;
      const key = `${file}\0${symbol}`;
      if (!found.has(key)) found.set(key, {rule: 'product-file-readers', file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, symbol});
    };
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.importClause;
        const bindings = clause?.namedBindings;
        const names = bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((item) => !item.isTypeOnly).map((item) => item.name) : [];
        if (clause?.name) names.push(clause.name);
        if (bindings && ts.isNamespaceImport(bindings)) {
          const module = checker.getSymbolAtLocation(node.moduleSpecifier);
          for (const exported of module ? checker.getExportsOfModule(module) : []) {
            const surface = catalogued(exported);
            if (surface) record(node, `dependency:${surface}`);
          }
        }
        for (const name of names) { const surface = catalogued(checker.getSymbolAtLocation(name)); if (surface) record(node, `dependency:${surface}`); }
        if (PARSER_PACKAGES.has(node.moduleSpecifier.text) && node.moduleSpecifier.text !== 'yaml') record(node, `parser-dependency:${node.moduleSpecifier.text}`);
      }
      if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const module = checker.getSymbolAtLocation(node.moduleSpecifier);
        const exports = module ? checker.getExportsOfModule(module) : [];
        const names = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements.filter((item) => !item.isTypeOnly).map((item) => (item.propertyName ?? item.name).text) : undefined;
        for (const exported of exports) {
          if (names && !names.includes(exported.getName())) continue;
          const surface = catalogued(exported); if (surface) record(node, `dependency:${surface}`);
        }
      }
      if (ts.isCallExpression(node)) {
        const request = node.arguments[0];
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword && request && ts.isStringLiteralLike(request)) {
          const module = checker.getSymbolAtLocation(request);
          // A named destructure uses only its named exports. An imported namespace carries the whole surface.
          let value: ts.Node = node;
          while (ts.isAwaitExpression(value.parent) || ts.isParenthesizedExpression(value.parent)) value = value.parent;
          const binding = ts.isVariableDeclaration(value.parent) ? value.parent.name : undefined;
          const names = binding && ts.isObjectBindingPattern(binding) && !binding.elements.some(element => element.dotDotDotToken)
            ? binding.elements.map(element => (element.propertyName ?? element.name).getText(source))
            : undefined;
          for (const exported of module ? checker.getExportsOfModule(module) : []) {
            if (names && !names.includes(exported.getName())) continue;
            const dynamicSurface = catalogued(exported);
            if (dynamicSurface) record(node, `dynamic:${dynamicSurface}`);
          }
        }
        const surface = textCallee(node.expression);
        if (surface) record(node, `call:${surface}`);
        for (const callee of callees(node.expression)) {
          if (ts.isPropertyAccessExpression(callee)) {
            const receiver = callee.expression;
            if (receiver.getText() === 'Bun' && callee.name.text === 'file' && request && productPath(request, true)) record(node, 'filesystem:Bun.file');
            if (receiver.getText() === 'Bun.YAML' && callee.name.text === 'parse') record(node, 'parser-call:bun:parse');
          }
          const leaf = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
          const symbol = unalias(checker.getSymbolAtLocation(leaf));
          const directImport = imported(leaf) ?? (ts.isPropertyAccessExpression(callee) ? imported(callee.expression) : undefined);
          const packageName = directImport?.module ?? packageOf(symbol);
          const name = directImport && directImport.name !== '*' ? directImport.name : symbol?.getName() ?? (directImport && ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined);
          if ((packageName === 'node:fs' || packageName === 'fs' || packageName === 'node:fs/promises' || packageName === 'fs/promises' || packageName === '@types/node') && name && (FS_READS.has(name) || FS_PROBES.has(name)) && node.arguments[0] && productPath(node.arguments[0], FS_READS.has(name))) record(node, `filesystem:${name}`);
          if (packageName && PARSER_PACKAGES.has(packageName) && name && PARSER_CALLS.has(name)) {
            // Bundled YAML data imported with {type:'text'} is infrastructure, not product text.
            const input = node.arguments[0];
            const declarations = input && ts.isIdentifier(input) ? checker.getSymbolAtLocation(input)?.declarations ?? [] : [];
            const bundled = declarations.some((decl) => ts.isImportClause(decl) && ts.isImportDeclaration(decl.parent) && decl.parent.attributes !== undefined);
            if (!bundled) record(node, `parser-call:${packageName}:${name}`);
          }
        }
        // Inspect argument ASTs: strings naming git plumbing, never comments or command-like prose.
        const commandWords: string[] = [];
        const words = (part: ts.Node): void => { if (ts.isStringLiteralLike(part)) commandWords.push(part.text); ts.forEachChild(part, words); };
        for (const arg of node.arguments) words(arg);
        if ((commandWords.includes('cat-file') || (commandWords.includes('show') && !commandWords.includes('-s'))) && executes(node.expression)) record(node, 'git:file-text');
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return orderedViolations([...found.values()]);
}
