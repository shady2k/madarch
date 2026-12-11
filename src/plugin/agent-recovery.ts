/** Host-side state for an ACP unit and its plugin's restart policy. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AcpSessionOpenError } from '../fill/acp.js';
import { UnitBoundStop } from '../fill/unit-bound.js';
import { withSpanSync } from '../obs/trace.js';

const RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
const RECAP_CHARS = 1_000;
const WHERE = 'src/plugin/agent-recovery.ts:1';

type Park =
  | { readonly reason: 'crash-loop'; readonly at: number }
  | { readonly reason: 'rate-limit'; readonly at: number; readonly resetAt: number | null };

interface PluginState {
  readonly restarts: readonly number[];
  readonly park?: Park;
}

interface SessionState {
  readonly sessionId: string;
  readonly promptStarted: boolean;
  readonly answerTail?: string;
  readonly recap?: { readonly prompt: string; readonly answer: string; readonly cause: string };
}

export interface AcpRecoveryClock {
  readonly now: () => number;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const waitForReset = async (ms: number, signal: AbortSignal): Promise<void> => {
  await delay(ms, undefined, { signal });
};

function digest(parts: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function read<T>(file: string): T | undefined {
  try { return JSON.parse(withSpanSync('fs.read', { 'file.path': file }, () => readFileSync(file, 'utf8'))) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`${file}:1: ACP recovery state could not be read: ${String(error)} (${WHERE})`, { cause: error });
  }
}

function save(file: string, value: PluginState | SessionState): void {
  const scratch = `${file}.${randomUUID()}.tmp`;
  withSpanSync('fs.write', { 'file.path': file }, () => {
    try {
      writeFileSync(scratch, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      renameSync(scratch, file);
    } finally {
      rmSync(scratch, { force: true });
    }
  });
}

/** One product's plugin policy and the checkpoint of its admitted unit. */
export class AcpRecovery {
  readonly workspace: string;
  private readonly stateFile: string;
  private readonly sessionFile: string;
  private state: SessionState | undefined;

  constructor(
    folder: string, plugin: string, adapter: string, run: string, unit: string, private readonly prompt: string,
    private readonly clock: AcpRecoveryClock = { now: Date.now }, inputs = '',
  ) {
    const policy = join(folder, digest([plugin, adapter]));
    const sessions = join(policy, 'sessions');
    const key = digest([run, unit, inputs, prompt]);
    withSpanSync('fs.mkdir', { 'file.path': sessions }, () => mkdirSync(sessions, { recursive: true, mode: 0o700 }));
    this.stateFile = join(policy, 'plugin-state.json');
    this.sessionFile = join(sessions, `${key}.json`);
    this.workspace = join(sessions, key);
    this.state = read<SessionState>(this.sessionFile);
  }

  get sessionId(): string | undefined { return this.state?.sessionId; }
  get promptStarted(): boolean { return this.state?.promptStarted === true; }

  opened(sessionId: string): void {
    this.state = { sessionId, promptStarted: false };
    save(this.sessionFile, this.state);
  }

  startingPrompt(): void {
    if (this.state === undefined || this.state.promptStarted) return;
    this.state = { ...this.state, promptStarted: true };
    save(this.sessionFile, this.state);
  }

  heard(chunk: string): void {
    if (this.state === undefined || chunk === '') return;
    const answerTail = ((this.state.answerTail ?? '') + chunk).slice(-RECAP_CHARS);
    if (answerTail === this.state.answerTail) return;
    this.state = { ...this.state, answerTail };
    save(this.sessionFile, this.state);
  }

  contextLost(error: AcpSessionOpenError): never {
    if (this.state !== undefined) {
      this.state = { ...this.state, recap: {
        prompt: this.prompt.slice(0, RECAP_CHARS), answer: this.state.answerTail ?? '', cause: error.diagnostic.slice(0, RECAP_CHARS),
      } };
      save(this.sessionFile, this.state);
    }
    throw error;
  }

  clear(): void {
    withSpanSync('fs.remove', { 'file.path': this.sessionFile }, () => rmSync(this.sessionFile, { force: true }));
    withSpanSync('fs.remove', { 'file.path': this.workspace }, () => rmSync(this.workspace, { recursive: true, force: true }));
  }

  /** A restart is allowed three times within a rolling minute. A crash park requires an administrator to clear it. */
  restarting(): void {
    const state = read<PluginState>(this.stateFile) ?? { restarts: [] };
    this.assertNotDisabled(state.park);
    const at = this.clock.now();
    const restarts = state.restarts.filter(time => time > at - RESTART_WINDOW_MS);
    if (restarts.length >= RESTARTS) {
      const park = { reason: 'crash-loop', at } as const;
      save(this.stateFile, { restarts, park });
      this.assertNotDisabled(park);
    }
    save(this.stateFile, { ...state, restarts: [...restarts, at] });
  }

  rateLimited(retryAfterMs: number | null): void {
    const state = read<PluginState>(this.stateFile) ?? { restarts: [] };
    this.assertNotDisabled(state.park);
    const at = this.clock.now();
    const resetAt = retryAfterMs === null ? null : at + retryAfterMs;
    const park = { reason: 'rate-limit', at, resetAt: resetAt !== null && resetAt <= 8.64e15 ? resetAt : null } as const;
    save(this.stateFile, { ...state, park });
  }

  /** A waiting unit is still held to the caller's existing stop and wall-clock bounds. */
  async ready(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      if (this.state?.recap !== undefined) {
        const diagnostic = `${this.sessionFile}:1: session/load was previously refused. A recap of the failed restore is saved here.`;
        throw new AcpSessionOpenError(diagnostic, diagnostic);
      }
      const state = read<PluginState>(this.stateFile);
      const park = state?.park;
      if (park === undefined) return;
      this.assertNotDisabled(park);
      if (park.reason === 'crash-loop' || park.resetAt === null) {
        throw new UnitBoundStop('answer', `${this.stateFile}:1: ACP is parked for rate-limit; the adapter reported no reset time`);
      }
      const wait = park.resetAt - this.clock.now();
      if (wait <= 0) {
        save(this.stateFile, { restarts: state!.restarts });
        return;
      }
      await (this.clock.wait ?? waitForReset)(Math.min(wait, 2_147_483_647), signal);
    }
  }

  private assertNotDisabled(park: Park | undefined): void {
    if (park?.reason === 'crash-loop') {
      throw new UnitBoundStop('answer', `${this.stateFile}:1: ACP plugin parked for crash-loop after ${RESTARTS} restarts in ${RESTART_WINDOW_MS / 1_000} seconds`);
    }
  }
}
