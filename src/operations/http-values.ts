import type { WireType } from './contract.js';

export function decodeValue(value: string, type: WireType): unknown {
  if (type === 'integer') {
    const digits = value.startsWith('-') ? value.slice(1) : value;
    if (digits.length > 0 && Array.from(digits).every(digit => digit >= '0' && digit <= '9') && Number.isSafeInteger(Number(value))) return Number(value);
  }
  if (type === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
  return value;
}

/** Only an entire path segment prefixed with a colon is a parameter. */
export function operationPath(path: string, parameter: (name: string) => string): string {
  return path.split('/').map(part => part.startsWith(':') ? parameter(part.slice(1)) : part).join('/');
}
