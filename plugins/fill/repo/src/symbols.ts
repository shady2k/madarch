interface ExtractedSymbol {
  readonly name: string;
  readonly kind: "function" | "class" | "interface" | "type" | "enum" | "const";
  readonly exported: boolean;
  readonly isAbstract: boolean;
  readonly lineStart: number;
  readonly lineEnd: number;
}

interface ExtractedImport {
  readonly specifier: string;
  readonly line: number;
}

const CODE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const FN_RE = /^(export\s+)?(default\s+)?(async\s+)?function\s+([A-Za-z_$][\w$]*)\b/;
const CLASS_RE = /^(export\s+)?(default\s+)?(abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/;
const TYPE_RE = /^(export\s+)?(interface|type|enum)\s+([A-Za-z_$][\w$]*)\b/;
const CONST_RE = /^export\s+(const|let)\s+([A-Za-z_$][\w$]*)\b/;
const FROM_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/;
const CALL_IMP_RE = /\b(?:import|require)\(\s*["']([^"']+)["']\s*\)/g;

export function isCodeFile(rel: string): boolean {
  const dot = rel.lastIndexOf(".");
  return dot >= 0 && CODE_EXTS.has(rel.slice(dot));
}

function stripBlockComment(line: string, inBlock: boolean): { text: string; inBlock: boolean } {
  let text = line;
  if (inBlock) {
    const end = text.indexOf("*/");
    if (end < 0) return { text: "", inBlock: true };
    text = text.slice(end + 2);
  }
  const start = text.indexOf("/*");
  if (start < 0) return { text, inBlock: false };
  const close = text.indexOf("*/", start + 2);
  if (close >= 0) return { text: `${text.slice(0, start)} ${text.slice(close + 2)}`, inBlock: false };
  return { text: text.slice(0, start), inBlock: true };
}

function braceDelta(line: string): { delta: number; hasOpen: boolean } {
  let delta = 0;
  let hasOpen = false;
  for (const ch of line) {
    if (ch === "{") {
      delta += 1;
      hasOpen = true;
    } else if (ch === "}") delta -= 1;
  }
  return { delta, hasOpen };
}

function findBlockEnd(lines: readonly string[], startIdx: number): number {
  let depth = 0;
  let opened = false;
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const step = braceDelta(line);
    depth += step.delta;
    opened = opened || step.hasOpen;
    if (opened && depth <= 0) return i + 1;
    if (!opened && line.includes(";")) return i + 1;
  }
  return startIdx + 1;
}

function matchFnOrClass(trimmed: string): Omit<ExtractedSymbol, "lineStart" | "lineEnd"> | null {
  const fn = FN_RE.exec(trimmed);
  if (fn?.[4]) return { name: fn[4], kind: "function", exported: Boolean(fn[1]), isAbstract: false };
  const cls = CLASS_RE.exec(trimmed);
  return cls?.[4] ? { name: cls[4], kind: "class", exported: Boolean(cls[1]), isAbstract: Boolean(cls[3]) } : null;
}

function matchTypeOrConst(trimmed: string): Omit<ExtractedSymbol, "lineStart" | "lineEnd"> | null {
  const ty = TYPE_RE.exec(trimmed);
  if (ty?.[2] && ty[3]) {
    return {
      name: ty[3],
      kind: ty[2] as "interface" | "type" | "enum",
      exported: Boolean(ty[1]),
      isAbstract: false,
    };
  }
  const cn = CONST_RE.exec(trimmed);
  return cn?.[2] ? { name: cn[2], kind: "const", exported: true, isAbstract: false } : null;
}

const matchSymbol = (trimmed: string) => matchFnOrClass(trimmed) ?? matchTypeOrConst(trimmed);

function isTopLevelDecl(raw: string, trimmed: string): boolean {
  return Boolean(trimmed) && !trimmed.startsWith("//") && !raw.startsWith("  ") && !raw.startsWith("\t");
}

export function extractSymbols(content: string): ExtractedSymbol[] {
  const lines = content.split("\n");
  const out: ExtractedSymbol[] = [];
  let inBlock = false;
  for (let i = 0; i < lines.length; i += 1) {
    const stripped = stripBlockComment(lines[i] ?? "", inBlock);
    inBlock = stripped.inBlock;
    const trimmed = stripped.text.trim();
    if (!isTopLevelDecl(stripped.text, trimmed)) continue;
    const match = matchSymbol(trimmed);
    if (!match) continue;
    out.push({ ...match, lineStart: i + 1, lineEnd: match.kind === "const" ? i + 1 : findBlockEnd(lines, i) });
  }
  return out;
}

function pushCallImports(line: string, lineNo: number, out: ExtractedImport[]): void {
  CALL_IMP_RE.lastIndex = 0;
  for (let m = CALL_IMP_RE.exec(line); m !== null; m = CALL_IMP_RE.exec(line)) {
    if (m[1]) out.push({ specifier: m[1], line: lineNo });
  }
}

interface ImportScanState {
  pending: string;
  pendingLine: number;
}

function flushPendingImport(state: ImportScanState, trimmed: string, out: ExtractedImport[]): void {
  const hit = FROM_RE.exec(state.pending);
  if (hit?.[1]) {
    out.push({ specifier: hit[1], line: state.pendingLine });
    state.pending = "";
  } else if (trimmed.includes(";") || state.pending.length > 400) {
    state.pending = "";
  }
}

function stepImportLine(state: ImportScanState, trimmed: string, lineNo: number, out: ExtractedImport[]): void {
  pushCallImports(trimmed, lineNo, out);
  if (state.pending) state.pending = `${state.pending} ${trimmed}`;
  else if (/^(import|export)\b/.test(trimmed)) {
    state.pending = trimmed;
    state.pendingLine = lineNo;
  }
  if (state.pending) flushPendingImport(state, trimmed, out);
}

export function extractImports(content: string): ExtractedImport[] {
  const lines = content.split("\n");
  const out: ExtractedImport[] = [];
  const state: ImportScanState = { pending: "", pendingLine: 1 };
  let inBlock = false;
  for (let i = 0; i < lines.length; i += 1) {
    const stripped = stripBlockComment(lines[i] ?? "", inBlock);
    inBlock = stripped.inBlock;
    const trimmed = stripped.text.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    stepImportLine(state, trimmed, i + 1, out);
  }
  return out;
}
