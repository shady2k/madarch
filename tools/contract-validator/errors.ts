const ERROR_LINE =
  /^validate\d+\.errors = \[\{instancePath(?::([^,]+))?,schemaPath:("[^"]*"),keyword:"([^"]+)",params:(\{[^}]*\}),message:"[^"]*"\}\];$/;

function extract(source: string, pattern: RegExp, label: string): string {
  const match = pattern.exec(source);
  if (!match || match[1] === undefined) throw new Error(`Missing ${label} in generated validation error: ${source}`);
  return match[1];
}

function literal(value: string): string {
  return JSON.stringify(value);
}

function failCall(keyword: string, schemaPath: string, params: string, instancePath: string): string {
  if (keyword === "additionalProperties") {
    const key = extract(params, /additionalProperty:\s*([^,}]+)/, "additionalProperty");
    return `failAdditional(${key}, ${schemaPath}, ${instancePath})`;
  }
  if (keyword === "type") {
    const type = extract(params, /type:\s*"([^"]+)"/, "type");
    return `failType(${literal(type)}, ${schemaPath}, ${instancePath})`;
  }
  if (keyword === "minLength") {
    const limit = extract(params, /limit:\s*(\d+)/, "minLength limit");
    return `failMinLength(${limit}, ${schemaPath}, ${instancePath})`;
  }
  if (keyword === "maximum") {
    const limit = extract(params, /limit:\s*(-?\d+(?:\.\d+)?)/, "maximum limit");
    return `failMaximum(${limit}, ${schemaPath}, ${instancePath})`;
  }
  if (keyword === "minimum") {
    const limit = extract(params, /limit:\s*(-?\d+(?:\.\d+)?)/, "minimum limit");
    return `failMinimum(${limit}, ${schemaPath}, ${instancePath})`;
  }
  throw new Error(`Unsupported Ajv error keyword in closed profile generator: ${keyword}`);
}

export function errorReturn(line: string): string | undefined {
  const match = ERROR_LINE.exec(line);
  if (!match) return undefined;
  const [, rawInstancePath, schemaPath, keyword, params] = match;
  if (schemaPath === undefined || keyword === undefined || params === undefined) {
    throw new Error(`Malformed generated validation error: ${line}`);
  }
  const instancePath = rawInstancePath ?? "instancePath";
  return `return ${failCall(keyword, schemaPath, params, instancePath)};`;
}
