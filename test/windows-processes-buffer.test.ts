import { expect, test } from 'bun:test';
import { endWindowsProcesses, listWindowsProcesses } from '../src/adapters/windows-processes.js';

test('PowerShell process snapshots accept output larger than the default buffer', () => {
  const commandLine = 'x'.repeat(2 * 1024 * 1024);
  const stdout = JSON.stringify({ ProcessId: 1, ParentProcessId: 0, Name: 'test.exe', CommandLine: commandLine });
  const processes = listWindowsProcesses((_program, _args, options) => {
    expect(options.maxBuffer).toBeGreaterThanOrEqual(Buffer.byteLength(stdout));
    return { status: 0, stdout, stderr: '' };
  });
  expect(processes?.[0]?.commandLine).toBe(commandLine);
});

test('overflow after termination starts never invokes another PowerShell', () => {
  const programs: string[] = [];
  const result = endWindowsProcesses([{ pid: 10, created: 100 }], (program) => {
    programs.push(program);
    return {
      error: Object.assign(new Error('spawnSync ENOBUFS'), { code: 'ENOBUFS' }),
      status: null, stdout: '', stderr: '',
    };
  });
  expect(result).toBeUndefined();
  expect(programs).toEqual(['powershell']);
});
