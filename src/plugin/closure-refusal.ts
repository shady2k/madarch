/** A plugin closure refusal, with the full source path and line. */
export class ClosureRefusal extends Error {
  readonly code: string;
  readonly file: string;
  readonly line: number;
  constructor(code: string, message: string, file: string, line = 1) {
    super(message);
    this.name = 'ClosureRefusal';
    this.code = code;
    this.file = file;
    this.line = line;
  }
}

/**
 * The closure refusals that cannot change between attempts: another attempt
 * reads the same plugin files under the same interpreter and meets the same
 * refusal, so the fill fails the unit at once instead of spending retries on
 * it. These are the interpreter pin and the shape of the closure, contract and
 * manifest, and closures outside the release trust set. A transient
 * `closure-changed` still allows another attempt against settled files.
 */
export const PERMANENT_CLOSURE_REFUSALS: ReadonlySet<string> = new Set([
  'interpreter-pin',
  'plugin-manifest',
  'plugin-entry',
  'plugin-contract',
  'plugin-capabilities',
  'plugin-sdk-conflict',
  'plugin-import',
  'plugin-dependency',
  'plugin-dependencies',
  'closure-symlink',
  'closure-lock',
  'needs-approval',
  'sandbox-unavailable',
  'agent-prompt',
  'plugin-filesystem',
  'fill-declaration',
]);
