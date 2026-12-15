export interface AcpCommandDiagnostic {
  readonly exitCode?: number;
  readonly text?: string;
  readonly cut?: true;
  readonly unavailable?: true;
}

const MAX_INPUT_BYTES = 64 * 1024;
const MAX_COMMAND_BYTES = 2048;
const MAX_ATTEMPT_BYTES = 16 * 1024;

export function redactAcpText(text: string, secrets: readonly string[]): string {
  // Replace every match in one pass, including overlapping secrets and secrets
  // that happen to contain part of the replacement marker.
  const hidden = new Uint8Array(text.length);
  for (const secret of secrets) {
    if (secret === '') continue;
    for (let start = text.indexOf(secret); start !== -1; start = text.indexOf(secret, start + 1)) {
      hidden.fill(1, start, start + secret.length);
    }
  }
  let clean = '';
  for (let index = 0; index < text.length; index += 1) {
    if (hidden[index] === 0) clean += text[index];
    else if (index === 0 || hidden[index - 1] === 0) clean += '[redacted]';
  }
  const lines: string[] = [];
  let inHeader = false;
  for (const line of clean.split('\n')) {
    if (inHeader && (line.startsWith(' ') || line.startsWith('\t'))) continue;
    inHeader = containsAuthorizationHeader(line);
    lines.push(inHeader ? 'Authorization: [redacted]' : line);
  }
  return lines.join('\n');
}

function containsAuthorizationHeader(line: string): boolean {
  const word = 'authorization';
  const lower = line.toLowerCase();
  for (let start = lower.indexOf(word); start !== -1; start = lower.indexOf(word, start + word.length)) {
    const suffix = lower.slice(start + word.length);
    const field = suffix.startsWith('"') || suffix.startsWith("'") ? suffix.slice(1) : suffix;
    const delimiter = field.trimStart()[0];
    if (delimiter === ':' || delimiter === '=') return true;
  }
  return false;
}

interface CommandUpdate {
  readonly content?: readonly { type?: unknown; content?: { type?: unknown; text?: unknown } }[];
  readonly sessionUpdate?: string;
  readonly status?: string;
  readonly toolCallId?: string;
  readonly rawOutput?: { exit_code?: unknown } | string;
  readonly _meta?: {
    terminal_output_delta?: { terminal_id?: unknown; data?: unknown };
    terminal_exit?: { terminal_id?: unknown; exit_code?: unknown };
  };
}

function finalOutput(update: CommandUpdate): string | undefined {
  if (update.content === undefined) return typeof update.rawOutput === 'string' ? update.rawOutput : undefined;
  let held = '';
  for (const part of update.content) {
    if (part?.type !== 'content' || part.content?.type !== 'text' || typeof part.content.text !== 'string'
      || held.length + part.content.text.length > MAX_INPUT_BYTES) return undefined;
    held += part.content.text;
  }
  return held === '' ? undefined : held;
}

/** Hold terminal chunks only during the turn. A failed tool can publish one redacted snapshot. */
export function acpCommandDiagnostics(secrets: readonly string[], allowText: boolean) {
  let remaining = MAX_ATTEMPT_BYTES;
  let rawBytes = 0;
  const terminals = new Map<string, string | null>();
  const recorded = new Set<string>();

  return {
    clear() { terminals.clear(); rawBytes = 0; },
    observe(raw: unknown): AcpCommandDiagnostic | undefined {
      const update = raw as CommandUpdate;
      const id = update.toolCallId;
      if (id === undefined || id.length > 512) return undefined;
      if (update.sessionUpdate === 'tool_call' && update.content?.some(part => part.type === 'terminal') && terminals.size < 32) {
        if (allowText) terminals.set(id, '');
        return undefined;
      }
      const delta = update._meta?.terminal_output_delta;
      const buffered = terminals.get(id);
      if (delta?.terminal_id === id && typeof delta.data === 'string' && typeof buffered === 'string') {
        const bytes = Buffer.byteLength(delta.data);
        if (rawBytes + bytes <= MAX_INPUT_BYTES) {
          rawBytes += bytes;
          terminals.set(id, buffered + delta.data);
        } else {
          // A dropped chunk may contain either half of a secret.
          rawBytes -= Buffer.byteLength(buffered);
          terminals.set(id, null);
        }
      }
      if (update.status !== 'failed' && update.status !== 'completed') return undefined;
      const terminal = terminals.get(id);
      terminals.delete(id);
      if (typeof terminal === 'string') rawBytes -= Buffer.byteLength(terminal);
      if (update.sessionUpdate !== 'tool_call_update' || update.status !== 'failed') return undefined;

      const end = update._meta?.terminal_exit;
      const code = end?.terminal_id === id ? end.exit_code : typeof update.rawOutput === 'object' ? update.rawOutput?.exit_code : undefined;
      const metadata = typeof code === 'number' && Number.isSafeInteger(code) ? { exitCode: code } : {};
      if (!allowText || remaining === 0 || recorded.size >= 300 || recorded.has(id)) return { ...metadata, unavailable: true };
      recorded.add(id);
      const original = finalOutput(update) ?? (end?.terminal_id === id ? terminal : undefined);
      if (!original || Buffer.byteLength(original) > MAX_INPUT_BYTES) return { ...metadata, unavailable: true };
      const clean = redactAcpText(original, secrets);
      const budget = Math.min(remaining, MAX_COMMAND_BYTES);
      let size = 0;
      let text = '';
      for (const character of clean) {
        const bytes = Buffer.byteLength(character);
        if (size + bytes > budget) break;
        size += bytes;
        text += character;
      }
      remaining -= size;
      return { ...metadata, text, ...(text === clean ? {} : { cut: true }) };
    },
  };
}
