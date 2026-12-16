import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript-api';

/** Native controls and disclosure/table structure belong to components/ui. */
export const RAW_UI_ELEMENTS = new Set([
  'button', 'input', 'select', 'option', 'optgroup', 'textarea', 'label', 'form',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'details', 'summary', 'dialog', 'progress', 'meter',
]);

/**
 * The elements that draw a picture: the SVG surface and the marks inside it, and the canvas (ALX-2784, PR B). A page shows
 * a diagram through the registered renderer of its `diagram` section (decision 0036, sections 7 and 8); a component that
 * draws its own picture is a second renderer nobody registered, and CI refuses it here.
 *
 * `text`, `title`, `desc` and `image` are left out: each is an HTML element of its own outside an `<svg>`, and the SVG
 * surface above is what carries a picture's words.
 */
export const DRAWING_ELEMENTS = new Set([
  'svg', 'canvas', 'g', 'defs', 'marker', 'mask', 'clipPath', 'pattern', 'linearGradient', 'radialGradient', 'stop',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'use', 'symbol', 'textPath', 'tspan',
]);

/**
 * The kit's drawing primitives: the SVG parts of `components/ui/drawing.tsx`. A page component that imports them draws a
 * picture with the kit's class names, which is a private renderer all the same — the kit owns them for the kit's own
 * preview and for the renderer panes, and a page's `diagram` section draws through the registered renderer.
 */
export const DRAWING_PRIMITIVES = new Set([
  'Drawing', 'DrawingGroup', 'DrawingLink', 'DrawingPath', 'DrawingRect', 'DrawingText', 'DrawingDefinitions', 'DrawingMarker', 'DrawingTitle',
]);

/**
 * The production files the drawing rules except, each for a stated reason (ALX-2784, PR B: a narrow exception, never a
 * folder by name).
 */
export const DRAWING_EXCEPTIONS: Readonly<Record<string, string>> = {
  'wiki/app/src/kit-page.tsx': 'the kit review surface (decision 0020) shows every kit component, drawing primitives included',
};

/**
 * The kit's own drawing surfaces, each for a stated reason (ALX-2806, finding 5): the three modules that own a picture —
 * the kit's drawing parts, the shell's brand mark and the viewport frame a registered renderer's picture stands in. Every
 * other module under `components/ui` is read like a page: a new component that draws an `<svg>` is a private renderer there
 * as much as anywhere else.
 */
export const KIT_DRAWING_MODULES: Readonly<Record<string, string>> = {
  'wiki/app/src/components/ui/drawing.tsx': "the kit's drawing parts: the SVG surface, its marks and the DOM the renderer panes mount",
  'wiki/app/src/components/ui/shell.tsx': "the shell's brand mark, the app's own icon drawn once",
  'wiki/app/src/components/ui/diagram-viewport.tsx': "the viewport frame a registered renderer's picture is placed in",
};

/** The canvas contexts that make a picture: an element's own `getContext()` method answers its data and is no drawing. */
export const DRAWING_CONTEXTS = new Set(['2d', 'webgl', 'webgl2', 'bitmaprenderer', 'webgpu']);

/** The SVG namespace: an element made in it is a mark of a picture. */
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

export const UI_RULES = [
  'raw-ui-element', 'inline-style', 'styled-components', 'arbitrary-tailwind', 'local-styled-component', 'dialog-whole-scroll', 'sidebar-missing-icon',
  'drawing-element', 'drawing-factory', 'drawing-markup', 'drawing-primitive',
] as const;
export type UiRule = typeof UI_RULES[number];

/**
 * The rules that take no baseline: a self-written renderer or a private drawing wrapper is fixed, never listed
 * (ALX-2784, PR B). `readUiBaseline` refuses an entry of one, so the frozen list cannot hold a waiver for it.
 */
export const UI_NO_BASELINE_RULES: readonly UiRule[] = ['drawing-element', 'drawing-factory', 'drawing-markup', 'drawing-primitive'];
export interface UiDebt {
  readonly rule: UiRule;
  readonly file: string;
  readonly subject: string;
}
export interface UiViolation extends UiDebt {
  readonly line: number;
}
export const UI_BASELINE = '.architecture/ui-violations.json';

/**
 * The frame's page slot (ALX-3183): `app.tsx` chooses what a page is in one place, and the choice is the product's template
 * answer. A page written in the app beside it is a second surface the templates already draw — the ratchet below counts them,
 * and the count only shrinks.
 */
export const TEMPLATE_PAGE_FILE = 'wiki/app/src/app.tsx';

/** The ratchet's frozen count of pages the app writes beside the templates (ALX-3183). */
export const TEMPLATE_PAGE_BASELINE = '.architecture/ui-template-pages.json';

/**
 * The one page the frame draws itself: the kit's review surface (decision 0020). It reviews the components, not the
 * product's kinds, so no template holds it.
 */
export const TEMPLATE_PAGE_ALLOWED: readonly string[] = ['KitPage'];

/**
 * The frame's own parts that may stand in the container the page slot is drawn in (ALX-3183, review finding 1): the
 * breadcrumb, the loading shape the page slot shows while an answer walks, and the template view that draws it. Every other
 * component beside `{page}` there is a page the app writes beside the templates, whether it is put in the slot or beside it.
 */
export const TEMPLATE_PAGE_CONTEXT_ALLOWED: readonly string[] = ['PageBreadcrumb', 'PageLoading', 'PageView'];

/** A page component `app.tsx` writes in its page slot, where the product's templates answer. */
export interface TemplatePage {
  readonly component: string;
  readonly line: number;
}

/**
 * The pages `app.tsx` draws beside the product's templates (ALX-3183). The frame's page slot is the module's one variable
 * `page` that its body renders, and a page reaches the reader in one of two ways: a component the slot draws — followed
 * through the module's own variables to what they hold (`const manual = <ProblemsPage />; const page = manual`, and
 * `const page = <>{manual}</>`), or a component standing beside `{page}` in the container it is drawn in
 * (`<Stack>{page}{manual}</Stack>`). Both are counted, and a value handed in through `{...}` is followed as the variable it
 * holds; the kit's review surface and the frame's own parts of that container are allowed. A component that stands anywhere
 * else, and that neither the slot nor its container reaches, is no page of the slot.
 *
 * A module whose slot the gate cannot read is refused, never passed: no `page` variable at all, or more than one (a shadowed
 * `page` lower in the module), means the count cannot be trusted, and a silent zero is not a gate.
 */
export function templatePages(source: string, file = TEMPLATE_PAGE_FILE): TemplatePage[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const constants = new Map<string, ts.Expression[]>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const held = constants.get(node.name.text) ?? [];
      held.push(node.initializer);
      constants.set(node.name.text, held);
    }
    ts.forEachChild(node, collect);
  };
  collect(tree);
  const slots = constants.get('page') ?? [];
  if (slots.length !== 1) {
    throw new Error(`${TEMPLATE_PAGE_FILE}:1: the page slot is the module's one \`page\` variable, and this module declares ${slots.length === 0 ? 'none' : String(slots.length)}; name it \`page\` — a slot the ratchet cannot read is not a pass`);
  }
  const found = new Map<string, TemplatePage>();
  const lineOf = (node: ts.Node): number => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  const record = (node: ts.Node, component: string, allowed: readonly string[]): void => {
    if (allowed.includes(component)) return;
    const line = lineOf(node);
    found.set(`${String(line)}\u0000${component}`, { component, line });
  };
  const componentTag = (node: ts.Node): ts.Identifier | undefined => {
    const tag = ts.isJsxElement(node) ? node.openingElement.tagName : ts.isJsxSelfClosingElement(node) ? node.tagName : undefined;
    return tag !== undefined && ts.isIdentifier(tag) && /^[A-Z]/.test(tag.text) ? tag : undefined;
  };
  /** What an element's children draw: a component is a page and its children are its own content; a fragment or a plain
   * element is a wrapper, and the value inside `{...}` is followed to the page it holds. */
  const inside = (node: ts.Node, seen: ReadonlySet<string>, depth: number, allowed: readonly string[]): void => {
    if (depth > 16) return;
    const tag = componentTag(node);
    if (tag !== undefined) {
      record(node, tag.text, allowed);
      return;
    }
    if (!ts.isJsxElement(node) && !ts.isJsxFragment(node)) return;
    for (const child of node.children) {
      if (ts.isJsxExpression(child)) {
        if (child.expression !== undefined) drawn(child.expression, seen, depth + 1, allowed);
      } else inside(child, seen, depth + 1, allowed);
    }
  };
  /** Every component an expression draws, following the module's own variables to the initializer each holds. */
  const drawn = (expression: ts.Expression, seen: ReadonlySet<string>, depth: number, allowed: readonly string[]): void => {
    if (depth > 16) return;
    if (ts.isIdentifier(expression)) {
      const targets = constants.get(expression.text) ?? [];
      if (targets.length !== 1 || seen.has(expression.text)) return;
      drawn(targets[0]!, new Set([...seen, expression.text]), depth + 1, allowed);
      return;
    }
    // The branches a page is chosen in are the slot's own: a variable there is the page it holds.
    if (ts.isConditionalExpression(expression)) {
      drawn(expression.whenTrue, seen, depth + 1, allowed);
      drawn(expression.whenFalse, seen, depth + 1, allowed);
      return;
    }
    if (ts.isBinaryExpression(expression) &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(expression.operatorToken.kind)) {
      drawn(expression.left, seen, depth + 1, allowed);
      drawn(expression.right, seen, depth + 1, allowed);
      return;
    }
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression)) {
      drawn(expression.expression, seen, depth + 1, allowed);
      return;
    }
    if (ts.isJsxExpression(expression)) {
      if (expression.expression !== undefined) drawn(expression.expression, seen, depth + 1, allowed);
      return;
    }
    if (ts.isJsxElement(expression) || ts.isJsxFragment(expression) || ts.isJsxSelfClosingElement(expression)) {
      inside(expression, seen, depth, allowed);
      return;
    }
    // An argument that hands the page in (a call, an array, a template) still reaches the reader: read what it holds.
    ts.forEachChild(expression, (child) => {
      if (ts.isJsxExpression(child) && child.expression !== undefined) drawn(child.expression, seen, depth + 1, allowed);
    });
  };
  // The slot's own pages: the `page` initializer and every variable it hands the page to.
  drawn(slots[0]!, new Set(['page']), 0, TEMPLATE_PAGE_ALLOWED);
  // The pages beside the slot: everything the container renders beside `{page}`, the frame's own parts aside.
  const beside = (node: ts.Node): void => {
    if (ts.isJsxExpression(node) && node.expression !== undefined && ts.isIdentifier(node.expression) && node.expression.text === 'page' &&
      node.parent !== undefined && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      for (const child of node.parent.children) {
        if (child === node) continue;
        if (ts.isJsxExpression(child)) {
          if (child.expression !== undefined) drawn(child.expression, new Set(['page']), 1, TEMPLATE_PAGE_CONTEXT_ALLOWED);
        } else inside(child, new Set(['page']), 1, TEMPLATE_PAGE_CONTEXT_ALLOWED);
      }
    }
    ts.forEachChild(node, beside);
  };
  beside(tree);
  return [...found.values()].sort((left, right) => left.line - right.line || compare(left.component, right.component));
}

/** The frozen count, read from the ratchet's file: a whole number, never negative. */
export function readTemplatePageBudget(text: string): number {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`expected a JSON object of one whole count ({"pages": 0}): ${(error as Error).message}`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'pages') {
    throw new Error('expected a JSON object of one whole count ({"pages": 0})');
  }
  const pages = (value as { pages: unknown }).pages;
  if (typeof pages !== 'number' || !Number.isInteger(pages) || pages < 0) throw new Error('the count must be a whole number, never negative');
  return pages;
}

/** The ratchet's file for a count, as the check writes it. */
export function renderTemplatePageBudget(count: number): string {
  return `${JSON.stringify({ pages: count }, null, 2)}\n`;
}
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const debtKey = (entry: UiDebt): string => JSON.stringify([entry.rule, entry.file, entry.subject]);

export function isUiSource(file: string): boolean {
  return file.startsWith('wiki/app/src/') && (file.endsWith('.tsx') || file.endsWith('.ts')) &&
    !file.startsWith('wiki/app/src/components/ui/') &&
    !/(?:^|\/)(?:__tests__|__fixtures__)\//.test(file) && !/\.(?:test|spec|stories)\.tsx?$/.test(file);
}

/** Whether the drawing rules read the module (ALX-2806, finding 5): every production module of the app and of the kit except the kit's own drawing surfaces and the review page that shows them. */
function readsDrawing(file: string): boolean {
  return (file.startsWith('wiki/app/src/') && (file.endsWith('.tsx') || file.endsWith('.ts')) &&
    !/(?:^|\/)(?:__tests__|__fixtures__)\//.test(file) && !/\.(?:test|spec|stories)\.tsx?$/.test(file) &&
    DRAWING_EXCEPTIONS[file] === undefined && KIT_DRAWING_MODULES[file] === undefined);
}

/**
 * Parse TSX, not source-text patterns: comments and ordinary strings are not JSX.
 * Local components are PascalCase function declarations/variables, including
 * memo/forwardRef wrappers. This is a syntax boundary, not a type checker: aliases
 * in other modules and className strings computed elsewhere are not resolved.
 */
export function uiViolations(file: string, source: string): UiViolation[] {
  const kit = file.startsWith('wiki/app/src/components/ui/') && file.endsWith('.tsx') && !/\.(?:test|spec|stories)\.tsx$/.test(file);
  const draws = readsDrawing(file);
  // A production module the page rules skip is still read where it can draw a picture (ALX-2806, finding 5): a `.ts` module
  // of the kit that makes a canvas is a private renderer as much as a `.tsx` one, and the kit's own drawing modules are the
  // only files the drawing rules except.
  if (!isUiSource(file) && !kit && !draws) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const aliases = new Map<string, string>();
  const namespaces = new Set<string>();
  // The names a module takes from the kit's drawing parts and from React's element factories (ALX-2806, finding 5): a
  // namespace import draws as much as a named one, and `React.createElement('svg')` is the same picture as `<svg />`.
  const drawingNamespaces = new Set<string>();
  const reactNamespaces = new Set<string>();
  const reactFactories = new Set<string>();
  const REACT_FACTORY_NAMES = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV']);
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (/(?:^|\/)ui\/drawing\.js$/.test(module) || module === './drawing.js') {
      if (bindings && ts.isNamespaceImport(bindings)) drawingNamespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const entry of bindings.elements) aliases.set(entry.name.text, entry.propertyName?.text ?? entry.name.text);
      }
      continue;
    }
    if (module === 'react' || module.startsWith('react/jsx-')) {
      if (bindings && ts.isNamespaceImport(bindings)) reactNamespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const entry of bindings.elements) {
          const taken = entry.propertyName?.text ?? entry.name.text;
          if (REACT_FACTORY_NAMES.has(taken)) reactFactories.add(entry.name.text);
        }
      }
      continue;
    }
    if (!/(?:components\/ui\/|^\.\/)(?:dialog|sheet|navigation)\.js$/.test(module)) continue;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const entry of bindings.elements) aliases.set(entry.name.text, entry.propertyName?.text ?? entry.name.text);
    }
  }
  const constants = new Map<string, ts.Expression>();
  function collect(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  }
  collect(tree);
  const found: UiViolation[] = [];
  const occurrences = new Map<string, number>();
  function add(rule: UiRule, node: ts.Node, subject?: string): void {
    const fingerprint = subject ?? createHash('sha256').update(node.getText(tree).replace(/\s+/g, ' ')).digest('hex').slice(0, 20);
    const key = `${rule}:${fingerprint}`;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    found.push({ rule, file, subject: `${fingerprint}#${occurrence}`, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1 });
  }
  function intrinsic(node: ts.JsxOpeningLikeElement): boolean {
    return ts.isIdentifier(node.tagName) && /^[a-z]/.test(node.tagName.text);
  }
  /** The intrinsic tag a JSX element names, or undefined for a component of the app's own. */
  function intrinsicTag(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement): string | undefined {
    return ts.isIdentifier(node.tagName) && /^[a-z]/.test(node.tagName.text) ? node.tagName.text : undefined;
  }
  /** Whether the element stands inside another drawing element: one picture is one finding, at its surface. */
  function insideDrawing(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement): boolean {
    // An opening tag's parent is the element it opens, which is the drawing element itself, not its container.
    let cursor: ts.Node = ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : node;
    for (let parent: ts.Node | undefined = cursor.parent; parent !== undefined; parent = parent.parent) {
      if (ts.isJsxElement(parent) && DRAWING_ELEMENTS.has(intrinsicTag(parent.openingElement) ?? '')) return true;
      if (ts.isJsxSelfClosingElement(parent) && DRAWING_ELEMENTS.has(intrinsicTag(parent) ?? '')) return true;
    }
    return false;
  }
  /** The tag `document.createElement` is called with: a literal name, or undefined when the call reads a computed one. */
  function literalTag(argument: ts.Expression | undefined): string | undefined {
    if (argument === undefined) return undefined;
    if (ts.isStringLiteralLike(argument)) return argument.text;
    return undefined;
  }
  const DRAWING_MARKUP = /<(?:svg|canvas)(?=[\s/>])/i;
  /** Whether an expression, or the constant it names, holds SVG or canvas markup as text (ALX-2806, finding 5). */
  function holdsMarkup(expression: ts.Expression | undefined): boolean {
    if (expression === undefined) return false;
    const seen = new Set<ts.Node>();
    let found = false;
    function inspect(value: ts.Node): void {
      if (found || seen.has(value)) return;
      seen.add(value);
      if (ts.isIdentifier(value)) {
        const held = constants.get(value.text);
        if (held !== undefined) inspect(held);
        return;
      }
      if ((ts.isStringLiteralLike(value) || ts.isTemplateHead(value) || ts.isTemplateMiddle(value) || ts.isTemplateTail(value)) &&
        DRAWING_MARKUP.test(value.text)) { found = true; return; }
      ts.forEachChild(value, inspect);
    }
    inspect(expression);
    return found;
  }
  /** The expression a `dangerouslySetInnerHTML` attribute hands the DOM: the `__html` it states. */
  function innerHtmlOf(initializer: ts.JsxAttribute['initializer']): ts.Expression | undefined {
    if (initializer === undefined || !ts.isJsxExpression(initializer) || initializer.expression === undefined) return undefined;
    const object = initializer.expression;
    if (!ts.isObjectLiteralExpression(object)) return undefined;
    for (const property of object.properties) {
      if (ts.isPropertyAssignment(property) && property.name.getText(tree) === '__html') return property.initializer;
    }
    return undefined;
  }
  function containsStyledIntrinsic(node: ts.Node): boolean {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && intrinsic(node) &&
      node.attributes.properties.some(attr => ts.isJsxAttribute(attr) && attr.name.getText(tree) === 'className')) return true;
    // A nested callback can render JSX (map/conditional children), but a nested
    // declaration is not part of the outer component's returned tree.
    if (ts.isFunctionDeclaration(node)) return false;
    return ts.forEachChild(node, child => containsStyledIntrinsic(child) || undefined) ?? false;
  }
  function componentName(node: ts.Node): string | undefined {
    if (ts.isFunctionDeclaration(node)) return node.name?.text;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      let parent: ts.Node = node.parent;
      while (ts.isCallExpression(parent) || ts.isParenthesizedExpression(parent)) parent = parent.parent;
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
    }
    return undefined;
  }
  function returnsStyledJsx(node: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction): boolean {
    if (!node.body) return false;
    if (!ts.isBlock(node.body)) return containsStyledIntrinsic(node.body);
    function returns(current: ts.Node): boolean {
      if (ts.isReturnStatement(current)) return current.expression !== undefined && containsStyledIntrinsic(current.expression);
      if (ts.isFunctionLike(current)) return false;
      return ts.forEachChild(current, child => returns(child) || undefined) ?? false;
    }
    return returns(node.body);
  }
  function visit(node: ts.Node): void {
    if (!kit && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === 'styled-components' || node.moduleSpecifier.text.startsWith('styled-components/'))) add('styled-components', node);
    // A page draws its picture through its `diagram` section's registered renderer (decision 0036, sections 7 and 8): the
    // kit owns the surfaces, the renderer panes own the drawing, and a module that imports the SVG parts of the kit draws a
    // picture of its own with the kit's class names (ALX-2784, PR B).
    if (draws && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) &&
      (/(?:^|\/)ui\/drawing\.js$/.test(node.moduleSpecifier.text) || node.moduleSpecifier.text === './drawing.js')) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        // One finding per import, naming every drawing part it takes: a module that draws needs none of them.
        const taken = bindings.elements.map((entry) => entry.propertyName?.text ?? entry.name.text).filter((name) => DRAWING_PRIMITIVES.has(name));
        if (taken.length > 0) add('drawing-primitive', node, [...taken].sort(compare).join(','));
      }
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const rawTag = node.tagName.getText(tree);
      const tag = ts.isPropertyAccessExpression(node.tagName) && ts.isIdentifier(node.tagName.expression) && namespaces.has(node.tagName.expression.text)
        ? node.tagName.name.text : aliases.get(rawTag) ?? rawTag;
      // The SVG surface and its marks, and the canvas: a picture the app draws itself instead of showing its renderer's.
      const drawn = intrinsicTag(node);
      if (draws && drawn !== undefined && DRAWING_ELEMENTS.has(drawn) && !insideDrawing(node)) add('drawing-element', node);
      // The kit's drawing parts taken through a namespace draw exactly what the named ones draw (ALX-2806, finding 5).
      if (draws && ts.isPropertyAccessExpression(node.tagName) && ts.isIdentifier(node.tagName.expression) &&
        drawingNamespaces.has(node.tagName.expression.text) && DRAWING_PRIMITIVES.has(node.tagName.name.text)) {
        add('drawing-primitive', node, node.tagName.name.text);
      }
      if (!kit && ['NavigationLink', 'NavigationGroupTrigger', 'NavigationSubheading'].includes(tag)) {
        const icon = node.attributes.properties.find(attr => ts.isJsxAttribute(attr) && attr.name.getText(tree) === 'icon');
        const value = icon && ts.isJsxAttribute(icon) && icon.initializer && ts.isJsxExpression(icon.initializer) ? icon.initializer.expression : undefined;
        const empty = value && (value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.FalseKeyword || value.kind === ts.SyntaxKind.TrueKeyword || (ts.isIdentifier(value) && value.text === 'undefined'));
        if (!icon || !ts.isJsxAttribute(icon) || !icon.initializer || empty) add('sidebar-missing-icon', node);
      }
      if (!kit && intrinsic(node) && RAW_UI_ELEMENTS.has(node.tagName.getText(tree))) add('raw-ui-element', node);
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr)) continue;
        if (!kit && attr.name.getText(tree) === 'style') add('inline-style', attr);
        if (attr.name.getText(tree) === 'className' && attr.initializer) {
          let arbitrary = false;
          let scroll = false;
          const inspected = new Set<ts.Node>();
          function inspect(value: ts.Node): void {
            if (inspected.has(value)) return;
            inspected.add(value);
            if (ts.isIdentifier(value)) {
              const initializer = constants.get(value.text);
              if (initializer) inspect(initializer);
            }
            if ((ts.isStringLiteralLike(value) || ts.isTemplateHead(value) || ts.isTemplateMiddle(value) || ts.isTemplateTail(value)) &&
              (/(?:^|\s)[^\s]*\[/.test(value.text) || /(?:^|\s)(?:[\w-]+:)*max-w-(?:prose|xs|sm|md|lg|xl|[2-7]xl)(?=\s|$)/.test(value.text))) arbitrary = true;
            if ((ts.isStringLiteralLike(value) || ts.isTemplateHead(value) || ts.isTemplateMiddle(value) || ts.isTemplateTail(value)) && /(?:^|\s)(?:[\w-]+:)*overflow(?:-y)?-(?:auto|scroll)(?=\s|$)/.test(value.text)) scroll = true;
            ts.forEachChild(value, inspect);
          }
          inspect(attr.initializer);
          if (scroll && ['DialogContent', 'DialogPreview', 'SheetContent', 'DialogPrimitive.Content'].includes(tag)) add('dialog-whole-scroll', node);
          if (!kit && arbitrary) add('arbitrary-tailwind', attr);
        }
      }
    }
    if (!kit && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node))) {
      const name = componentName(node);
      if (name && /^[A-Z]/.test(name) && returnsStyledJsx(node)) add('local-styled-component', node, name);
    }
    // The factories a self-written renderer reaches for (ALX-2784, PR B; ALX-2806, finding 5): `document.createElement` and
    // React's own `createElement` make a drawing tag or one nobody can name, and answer a panel or a style element fine,
    // which is what the renderer panes do. `createElementNS` makes a mark in the SVG namespace or a drawing element, and
    // answers the XHTML elements the app's own DOM work builds. `getContext` is a canvas's drawing surface only for the
    // contexts that draw: an element's own `getContext()` method answers its data and is no picture.
    if (draws && ts.isCallExpression(node)) {
      const callee = node.expression;
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
      const documentFactory = method === 'createElement' && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'document';
      const reactFactory = (ts.isIdentifier(callee) && reactFactories.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && reactNamespaces.has(callee.expression.text) && REACT_FACTORY_NAMES.has(callee.name.text));
      if (method === 'createElementNS') {
        const namespace = literalTag(node.arguments[0]);
        const element = literalTag(node.arguments[1]);
        if (namespace === SVG_NAMESPACE || element === undefined || DRAWING_ELEMENTS.has(element)) add('drawing-factory', node);
      } else if (method === 'getContext') {
        const context = literalTag(node.arguments[0]);
        if (context !== undefined && DRAWING_CONTEXTS.has(context)) add('drawing-factory', node);
      } else if (documentFactory || reactFactory) {
        const tag = literalTag(node.arguments[0]);
        // A component of the app's own is no tag: `createElement(Panel)` builds no picture.
        const component = node.arguments[0] !== undefined && ts.isIdentifier(node.arguments[0]) && /^[A-Z]/.test((node.arguments[0] as ts.Identifier).text);
        if (!component && (tag === undefined || DRAWING_ELEMENTS.has(tag))) add('drawing-factory', node);
      }
      if (method === 'insertAdjacentHTML' && holdsMarkup(node.arguments[1])) add('drawing-markup', node);
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'document' &&
        (callee.name.text === 'write' || callee.name.text === 'writeln') && holdsMarkup(node.arguments[0])) add('drawing-markup', node);
    }
    if (draws && ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'OffscreenCanvas') add('drawing-factory', node);
    // A picture written as markup is the same self-written renderer in a string (ALX-2784, PR B; ALX-2806, finding 5): the
    // rule reads the places that put markup into the DOM — `dangerouslySetInnerHTML`, `innerHTML`/`outerHTML`, an adjacent
    // insertion, `document.write` — so a literal `<svg>` in help, a selector or a sentence is no picture.
    if (draws && ts.isJsxAttribute(node) && node.name.getText(tree) === 'dangerouslySetInnerHTML') {
      const html = innerHtmlOf(node.initializer);
      if (holdsMarkup(html)) add('drawing-markup', node);
    }
    if (draws && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) && ['innerHTML', 'outerHTML'].includes(node.left.name.text) && holdsMarkup(node.right)) {
      add('drawing-markup', node);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found.sort((a, b) => compare(debtKey(a), debtKey(b)));
}

export function scanUi(root: string): UiViolation[] {
  const found: UiViolation[] = [];
  function walk(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else {
        const file = relative(root, path).split('\\').join('/');
        const kit = file.startsWith('wiki/app/src/components/ui/') && (file.endsWith('.tsx') || file.endsWith('.ts')) && !/\.stories\.tsx?$/.test(file);
        if (isUiSource(file) || kit) found.push(...uiViolations(file, readFileSync(path, 'utf8')));
      }
    }
  }
  walk(resolve(root, 'wiki/app/src'));
  return found.sort((a, b) => compare(debtKey(a), debtKey(b)));
}

export function readUiBaseline(text: string): UiDebt[] {
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value) || !value.every(entry => entry && typeof entry === 'object' &&
    UI_RULES.includes(entry.rule) && typeof entry.file === 'string' && isUiSource(entry.file) && typeof entry.subject === 'string' &&
    Object.keys(entry).sort().join(',') === 'file,rule,subject')) throw new Error('expected an array of UI debt entries (rule, file, subject)');
  // A self-written renderer or a private drawing wrapper is fixed, never listed (ALX-2784, PR B): the frozen list holds no
  // entry of those rules, so no baseline can accept one.
  const unlistable = (value as UiDebt[]).find((entry) => UI_NO_BASELINE_RULES.includes(entry.rule));
  if (unlistable !== undefined) throw new Error(`${unlistable.rule} takes no baseline: a picture the app draws itself is fixed, never written into the list (${unlistable.file})`);
  return value as UiDebt[];
}

export function compareUiDebt(found: readonly UiDebt[], listed: readonly UiDebt[]): { added: UiDebt[]; stale: UiDebt[]; duplicated: UiDebt[] } {
  const actual = new Set(found.map(debtKey));
  const accepted = new Set(listed.map(debtKey));
  const seen = new Set<string>();
  return {
    added: found.filter(entry => !accepted.has(debtKey(entry))),
    stale: listed.filter(entry => !actual.has(debtKey(entry))),
    duplicated: listed.filter(entry => { const key = debtKey(entry); const duplicate = seen.has(key); seen.add(key); return duplicate; }),
  };
}

export function renderUiBaseline(found: readonly UiDebt[]): string {
  // A drawing-rule finding is never written even if a caller asks: the list holds no waiver for a self-written renderer.
  const listed = found.filter((entry) => !UI_NO_BASELINE_RULES.includes(entry.rule));
  return JSON.stringify([...listed].sort((a, b) => compare(debtKey(a), debtKey(b))).map(({ rule, file, subject }) => ({ rule, file, subject })), null, 2) + '\n';
}
