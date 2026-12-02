/**
 * The diagram palette, read from the kit's tokens of the current scheme (madarch-64o5.96; its colours restored by
 * madarch-47vw.15): every renderer draws its canvas, node fills, borders, label text, edges and their chips from these
 * values, so a diagram reads on the page it stands on in both schemes. The nodes take the kit's categorical hues, tinted
 * over the page: a node's kind keeps its own colour in either scheme instead of every node turning one grey, and the tint
 * stays light (or dark) enough for the label to keep its AA contrast.
 *
 * `getComputedStyle` resolves the tokens' variables to colours, so what is handed to a renderer or to an archify frame is
 * a concrete colour, never a var() the other document could not read.
 */
export interface DiagramTheme {
  /** The scheme the palette was read in: an archify frame paints itself in it. */
  readonly scheme: 'light' | 'dark';
  readonly canvas: string;
  /** The kit's categorical node fills: a kind takes one of these, a tint of the hue over the page. */
  readonly fills: readonly string[];
  /** The same categories' borders, a stronger tint of the hue: a node's edge names its kind beside its fill. */
  readonly strokes: readonly string[];
  readonly nodeBorder: string;
  readonly nodeText: string;
  readonly edge: string;
  readonly edgeLabelBg: string;
  readonly edgeLabelText: string;
  /** The page's own entity: its fill and border stand out from its neighbours. */
  readonly focusFill: string;
  readonly focusBorder: string;
}

/** The tokens the palette is read from, in one place. */
export const DIAGRAM_TOKENS = {
  canvas: '--surface-page',
  nodeBorder: '--border',
  nodeText: '--text',
  edge: '--text-muted',
  edgeLabelBg: '--surface-card',
  edgeLabelText: '--text',
  focusFill: '--surface-soft',
  focusBorder: '--text',
} as const;

/**
 * The kit's categorical hues, the palette's own order (madarch-64o5.82): the only tokens with hue, seven of them, each
 * already stepped for light and dark and checked for a colour-vision deficiency. A picture whose nodes carry a kind takes
 * them in this order, so the same kinds read alike from page to page.
 */
export const DIAGRAM_CATEGORY_TOKENS = [
  '--chart-cat-1',
  '--chart-cat-2',
  '--chart-cat-3',
  '--chart-cat-4',
  '--chart-cat-5',
  '--chart-cat-6',
  '--chart-cat-7',
] as const;

/**
 * How much of a category's hue a node carries: a fill stays a tint under the label, a stroke a stronger edge. The fill
 * keeps the label's AA contrast in both schemes (checked from tokens.css by `styles/diagram-contrast.test.ts`).
 */
const TINT = {
  fill: { light: 0.18, dark: 0.3 },
  stroke: { light: 0.55, dark: 0.6 },
} as const;

/** One colour as red, green, blue and alpha (0–255, alpha 0–1), from `rgb()`/`rgba()` or `#rgb[a]`/`#rrggbb[aa]`. */
function rgbaOf(value: string): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } | undefined {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/iu.exec(text);
  if (hex !== null) {
    const digits = hex[1]!;
    const at = (start: number, length: number): number => parseInt(digits.slice(start, start + length), 16);
    if (digits.length === 3 || digits.length === 4) return { r: at(0, 1) * 17, g: at(1, 1) * 17, b: at(2, 1) * 17, a: digits.length === 4 ? (at(3, 1) * 17) / 255 : 1 };
    if (digits.length === 6 || digits.length === 8) return { r: at(0, 2), g: at(2, 2), b: at(4, 2), a: digits.length === 8 ? at(6, 2) / 255 : 1 };
    return undefined;
  }
  const rgba = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/iu.exec(text);
  if (rgba === null) return undefined;
  return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) };
}

/**
 * A hue laid over the page at `amount` of itself, as `rgb()` a renderer's attribute can carry: a value the kit cannot
 * parse is handed on unchanged, so a browser whose computed style is something else keeps the token's own colour.
 */
function tinted(ground: string, hue: string, amount: number): string {
  const base = rgbaOf(ground);
  const top = rgbaOf(hue);
  if (base === undefined || top === undefined) return hue;
  const channel = (under: number, over: number): number => Math.round(under * (1 - amount) + over * amount);
  return `rgb(${String(channel(base.r, top.r))}, ${String(channel(base.g, top.g))}, ${String(channel(base.b, top.b))})`;
}

/**
 * The palette of one scheme, built from a token reader: the browser's computed style in the page, the kit's sheet in a
 * test. The canvas is the page a tint is laid over, so every fill and stroke is the concrete `rgb()` of that scheme.
 */
export function diagramPalette(token: (name: string) => string, scheme: 'light' | 'dark'): DiagramTheme {
  const canvas = token(DIAGRAM_TOKENS.canvas);
  const tints = (amount: number): string[] => DIAGRAM_CATEGORY_TOKENS.map((name) => tinted(canvas, token(name), amount));
  return {
    scheme,
    canvas,
    fills: tints(TINT.fill[scheme]),
    strokes: tints(TINT.stroke[scheme]),
    nodeBorder: token(DIAGRAM_TOKENS.nodeBorder),
    nodeText: token(DIAGRAM_TOKENS.nodeText),
    edge: token(DIAGRAM_TOKENS.edge),
    edgeLabelBg: token(DIAGRAM_TOKENS.edgeLabelBg),
    edgeLabelText: token(DIAGRAM_TOKENS.edgeLabelText),
    focusFill: token(DIAGRAM_TOKENS.focusFill),
    focusBorder: token(DIAGRAM_TOKENS.focusBorder),
  };
}

/** One token's computed value on the document's root. */
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The palette of the scheme on screen. */
export function readDiagramTheme(): DiagramTheme {
  return diagramPalette(token, window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
