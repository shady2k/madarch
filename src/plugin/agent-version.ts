import { execFile } from 'node:child_process';
import { withSpan } from '../obs/trace.js';

/** Admit only a short version token from process output before recording it in diagnostics. */
export function versionForDiagnostic(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64 || !'0123456789'.includes(value[0]!)) return null;
  const versionCharacters = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz.+-';
  return [...value].every((character) => versionCharacters.includes(character)) ? value : null;
}

/** Read the version of a resolved standalone OMP executable without starting an ACP session. */
export async function readOmpExecutableVersion(executable: string, searchPath: string): Promise<string | null> {
  return await withSpan('process.run', { 'process.command': executable, 'process.args': ['--version'] }, async () => {
    return await new Promise<string | null>((settle) => {
      execFile(executable, ['--version'], {
        encoding: 'utf8', env: { PATH: searchPath, NO_COLOR: '1' },
        timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: 4096,
      }, (error, stdout) => {
        const output = stdout.trim();
        settle(error === null && output.startsWith('omp/') ? versionForDiagnostic(output.slice('omp/'.length)) : null);
      });
    });
  });
}
