import ts from "typescript";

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

type NamedDeclaration =
  | ts.FunctionDeclaration
  | ts.ClassDeclaration
  | ts.InterfaceDeclaration
  | ts.TypeAliasDeclaration
  | ts.EnumDeclaration;

const declarationKinds: Record<NamedDeclaration["kind"], ExtractedSymbol["kind"]> = {
  [ts.SyntaxKind.FunctionDeclaration]: "function",
  [ts.SyntaxKind.ClassDeclaration]: "class",
  [ts.SyntaxKind.InterfaceDeclaration]: "interface",
  [ts.SyntaxKind.TypeAliasDeclaration]: "type",
  [ts.SyntaxKind.EnumDeclaration]: "enum",
};

function isNamedDeclaration(node: ts.Statement): node is NamedDeclaration {
  return Object.hasOwn(declarationKinds, node.kind);
}

function* bindingNames(name: ts.BindingName): Iterable<ts.Identifier> {
  if (ts.isIdentifier(name)) yield name;
  else for (const element of name.elements) if (ts.isBindingElement(element)) yield* bindingNames(element.name);
}

type SymbolDeclaration = Omit<ExtractedSymbol, "lineStart" | "lineEnd">;

function hasModifier(node: NamedDeclaration | ts.VariableStatement, kind: ts.SyntaxKind): boolean {
  return ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false;
}

function variableSymbols(node: ts.VariableStatement): SymbolDeclaration[] {
  const { declarations, flags } = node.declarationList;
  if (!(flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) || flags & ts.NodeFlags.Using) return [];
  if (!hasModifier(node, ts.SyntaxKind.ExportKeyword)) return [];
  return declarations.flatMap(({ name }) =>
    [...bindingNames(name)].map(({ text }) => ({ name: text, kind: "const", exported: true, isAbstract: false })),
  );
}

function declaredSymbols(node: ts.Statement): SymbolDeclaration[] {
  if (ts.isVariableStatement(node)) return variableSymbols(node);
  if (!isNamedDeclaration(node) || !node.name) return [];
  return [
    {
      name: node.name.text,
      kind: declarationKinds[node.kind],
      exported: hasModifier(node, ts.SyntaxKind.ExportKeyword),
      isAbstract: hasModifier(node, ts.SyntaxKind.AbstractKeyword),
    },
  ];
}

export function extractSymbols(path: string, content: string): ExtractedSymbol[] {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest);
  const out: ExtractedSymbol[] = [];
  let line = 1;
  let newline = content.indexOf("\n");
  // Git locators count LF-delimited lines. The parser also recognizes Unicode line separators.
  function lineAt(offset: number): number {
    while (newline !== -1 && newline < offset) {
      line += 1;
      newline = content.indexOf("\n", newline + 1);
    }
    return line;
  }
  for (const node of source.statements) {
    const declarations = declaredSymbols(node);
    if (!declarations.length) continue;
    const lineStart = lineAt(node.getStart(source));
    const lineEnd = lineAt(node.getEnd() - 1);
    for (const declaration of declarations) out.push({ ...declaration, lineStart, lineEnd });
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
