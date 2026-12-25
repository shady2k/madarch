const SVG_NS = "http://www.w3.org/2000/svg";
type Attrs = Readonly<Record<string, string | number | undefined>>;
export function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) node.setAttribute(key, String(value));
  }
  return node;
}
export function textEl(x: number, y: number, content: string, attrs: Attrs = {}): SVGTextElement {
  const node = el("text", { x, y, ...attrs });
  node.textContent = content;
  return node;
}
export function round(value: number): number {
  return Math.round(value * 100) / 100;
}
export function svgRoot(
  width: number,
  height: number,
  palette: "categorical" | "magnitude",
  title: string,
): SVGSVGElement {
  const svg = el("svg", {
    viewBox: `0 0 ${String(round(width))} ${String(round(height))}`,
    width: round(width),
    height: round(height),
    role: "img",
    "aria-label": title,
    "data-dg": "",
    ...(palette === "magnitude" ? { "data-dg-magnitude": "" } : { "data-chart-palette": "categorical" }),
  });
  const titleEl = el("title");
  titleEl.textContent = title;
  svg.append(titleEl);
  return svg;
}
export function maxOf(values: readonly (readonly number[])[]): number {
  let max = 0;
  for (const row of values) {
    for (const value of row) max = Math.max(max, value);
  }
  return max;
}
export function truncate(label: string, width: number): string {
  const limit = Math.max(2, Math.floor(width / 7));
  return label.length > limit ? `${label.slice(0, Math.max(1, limit - 1))}…` : label;
}
