const ALWAYS_TRUE = [
  /^if\(errors === 0\)\{$/,
  /^if\(_errs\d+ === errors\)\{$/,
  /^if\(errors === _errs\d+\)\{$/,
  /^if\(\(typeof data == "number"\) && \(isFinite\(data\)\)\)\{$/,
];
const TYPE_GUARD = /^if\(typeof (\w+) === "([^"]+)"\)\{$/;
const FOR_IN = /^for\(const (\w+) in data\)\{$/;
const NOT_KEY = /^if\(!\((\w+) === ("[^"]*")\)\)\{$/;
const VARIABLE = /typeof (\w+) == "number"/;

function countChar(line: string, char: string): number {
  let count = 0;
  for (const current of line) {
    if (current === char) count++;
  }
  return count;
}

function braceDelta(line: string): number {
  return countChar(line, "{") - countChar(line, "}");
}

function findClose(lines: readonly string[], start: number): number {
  let depth = 0;
  for (let index = start; index < lines.length; index++) {
    depth += braceDelta(lines[index] ?? "");
    if (depth === 0) return index;
    if (depth < 0) throw new Error(`Unbalanced generated braces at line ${String(index)}`);
  }
  throw new Error(`Unclosed generated block at line ${String(start)}`);
}

function group(match: RegExpExecArray, index: number): string {
  const value = match[index];
  if (value === undefined) throw new Error(`Missing generated match group ${String(index)}`);
  return value;
}

function unwrapAlways(lines: readonly string[]): string[] {
  let current = [...lines];
  for (;;) {
    const start = current.findIndex((line) => ALWAYS_TRUE.some((pattern) => pattern.test(line)));
    if (start < 0) return current;
    const end = findClose(current, start);
    current = [...current.slice(0, start), ...current.slice(start + 1, end), ...current.slice(end + 1)];
  }
}

interface IfElseBlock {
  thenBody: readonly string[];
  elseBody: readonly string[];
  end: number;
}

function readIfElse(lines: readonly string[], start: number): IfElseBlock {
  const thenEnd = findClose(lines, start);
  if (lines[thenEnd + 1] !== "else {") throw new Error(`Unsupported generated branch at line ${String(start)}`);
  const end = findClose(lines, thenEnd + 1);
  return { thenBody: lines.slice(start + 1, thenEnd), elseBody: lines.slice(thenEnd + 2, end), end };
}

function requireFailureBody(body: readonly string[], start: number): readonly string[] {
  if (body.length !== 1 || !(body[0] ?? "").startsWith("return failType(")) {
    throw new Error(`Unsupported generated failure branch at line ${String(start)}`);
  }
  return body;
}

function transformRoot(lines: readonly string[]): string[] {
  let current = [...lines];
  for (;;) {
    const start = current.indexOf('if(data && typeof data == "object" && !Array.isArray(data)){');
    if (start < 0) return current;
    const block = readIfElse(current, start);
    const failure = requireFailureBody(block.elseBody, start);
    const replacement = ["if(!isRecord(data)){", ...failure, "}", ...block.thenBody];
    current = [...current.slice(0, start), ...replacement, ...current.slice(block.end + 1)];
  }
}

function transformTypeChecks(lines: readonly string[]): string[] {
  let current = [...lines];
  for (;;) {
    const start = current.findIndex((line) => TYPE_GUARD.test(line));
    if (start < 0) return current;
    const match = TYPE_GUARD.exec(current[start] ?? "");
    if (!match) throw new Error(`Malformed generated type guard at line ${String(start)}`);
    const block = readIfElse(current, start);
    const failure = requireFailureBody(block.elseBody, start);
    const condition = `if(typeof ${group(match, 1)} !== "${group(match, 2)}"){`;
    current = [
      ...current.slice(0, start),
      condition,
      ...failure,
      "}",
      ...block.thenBody,
      ...current.slice(block.end + 1),
    ];
  }
}

function transformLoopLine(line: string): string {
  const loop = FOR_IN.exec(line);
  if (loop) return `for(const ${group(loop, 1)} of Object.keys(data)){`;
  const notKey = NOT_KEY.exec(line);
  if (notKey) return `if(${group(notKey, 1)} !== ${group(notKey, 2)}){`;
  return line;
}

function transformIntegerGuards(lines: readonly string[]): string[] {
  return lines.map((line) => {
    if (!line.startsWith("if(!(((typeof ")) return line;
    const match = VARIABLE.exec(line);
    if (!match) throw new Error(`Unsupported generated integer guard: ${line}`);
    const variable = group(match, 1);
    return `if(typeof ${variable} !== "number" || !Number.isInteger(${variable}) || !Number.isFinite(${variable})){`;
  });
}

function replaceNumberChecks(lines: readonly string[]): string[] {
  return lines.map((line) => line.replace(/\bisNaN\(/g, "Number.isNaN(").replace(/\bisFinite\(/g, "Number.isFinite("));
}

export function normalizeFlow(lines: readonly string[]): string[] {
  let current = unwrapAlways(lines);
  current = transformRoot(current);
  current = transformTypeChecks(current);
  current = replaceNumberChecks(current);
  current = current.map(transformLoopLine);
  current = transformIntegerGuards(current);
  return current.map((line) =>
    line === "return errors === 0;" ? "return null;" : line.replace(/^let (data\d+) = (.*);$/, "const $1 = $2;"),
  );
}
