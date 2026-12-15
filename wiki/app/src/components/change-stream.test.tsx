/**
 * The tab's one change stream (madarch-64o5.85): a stream the server answered with 503 must be replaced when the server
 * returns, and a revision that moved while the stream was away must not be discarded as the opening revision.
 */
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement, useEffect } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useChangeStream, useCommandRead, useCommandRefreshFailure } = await import('./command.js');
const { connectionGeneration, reportOffline, reportOnline } = await import('../connection.js');

afterAll(() => { GlobalRegistrator.unregister(); });

class FakeSource {
  static all: FakeSource[] = [];
  readyState = 0;
  closed = false;
  private readonly change: ((event: MessageEvent<string>) => void)[] = [];
  private readonly open: (() => void)[] = [];
  private readonly error: (() => void)[] = [];
  constructor() { FakeSource.all.push(this); }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    if (type === 'change') this.change.push(listener);
    if (type === 'open') this.open.push(listener as () => void);
    if (type === 'error') this.error.push(listener as () => void);
  }
  close(): void { this.closed = true; this.readyState = 2; }
  emitOpen(): void { for (const listener of this.open) listener(); }
  emitError(): void { for (const listener of this.error) listener(); }
  emit(data: string): void { for (const listener of this.change) listener({ data } as MessageEvent<string>); }
}

beforeEach(() => {
  FakeSource.all = [];
  (globalThis as { EventSource?: unknown }).EventSource = FakeSource as unknown as typeof EventSource;
});

function Reader({ onNotice = () => undefined }: { readonly onNotice?: (notice: unknown) => void }): null {
  useChangeStream('', onNotice);
  return null;
}

test('a stream the server refused is replaced when the server returns', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(Reader)); });
  try {
    expect(FakeSource.all).toHaveLength(1);
    FakeSource.all[0]!.readyState = 2;
    await act(async () => {
      reportOffline();
      reportOnline();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(FakeSource.all).toHaveLength(2);
    expect(FakeSource.all[0]!.closed).toBe(true);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test('a revision that moved while the stream was away is a change', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const seen: unknown[] = [];
  await act(async () => { root.render(createElement(Reader, { onNotice: (notice) => { seen.push(notice); } })); });
  try {
    const source = FakeSource.all[0]!;
    // The connection's opening revision is not a change; the next one is.
    source.emit(JSON.stringify({ revision: '1' }));
    source.emit(JSON.stringify({ revision: '2' }));
    expect(seen).toHaveLength(1);
    // The stream reconnects; its opening revision is 3 because a publication happened while it was away.
    source.emitOpen();
    source.emit(JSON.stringify({ revision: '3' }));
    expect(seen).toHaveLength(2);
    expect((seen[1] as { revision?: string }).revision).toBe('3');
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test('a read does not press the server while the link is away', async () => {
  let calls = 0;
  let reload: (() => void) | undefined;
  function ReadOnce(): null {
    const read = useCommandRead<{ ok: boolean }>('offline-read', async () => { calls += 1; return { ok: true }; });
    useEffect(() => { reload = read.reload; }, [read.reload]);
    return null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(ReadOnce)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  try {
    expect(calls).toBe(1);
    await act(async () => { reportOffline(); });
    await act(async () => { reload?.(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(calls).toBe(1);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    reportOnline();
  }
});

test('a notice names the scopes that moved, and the stream\u2019s first word is not a change', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const seen: { moved?: readonly string[] }[] = [];
  await act(async () => { root.render(createElement(Reader, { onNotice: (notice) => { seen.push(notice as { moved?: readonly string[] }); } })); });
  try {
    const source = FakeSource.all[0]!;
    // The opening notice names the revisions the page already reads on its own mount.
    source.emit(JSON.stringify({ revision: '1', catalogue: 'c1', fact: 'f1', run: 'r1' }));
    expect(seen).toHaveLength(0);
    // The run moved alone: the page reads the run, not the catalogue.
    source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f1', run: 'r2' }));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.moved).toEqual(['run']);
    // The same revision again is a duplicate wake, not a change.
    source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f1', run: 'r2', kinds: ['note'] }));
    expect(seen).toHaveLength(1);
    // A published catalogue moves one scope, and a published fact another.
    source.emit(JSON.stringify({ revision: '4', catalogue: 'c2', fact: 'f1', run: 'r2' }));
    source.emit(JSON.stringify({ revision: '5', catalogue: 'c2', fact: 'f2', run: 'r2', kinds: ['note'], facts: 3 }));
    expect(seen.map((notice) => notice.moved)).toEqual([['run'], ['catalogue'], ['fact']]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test('a read asked to read again while one stands makes one repeat, never a second request beside it', async () => {
  let calls = 0;
  let concurrent = 0;
  let peak = 0;
  const releases: (() => void)[] = [];
  let reload: (() => void) | undefined;
  const state: { held: number | null } = { held: null };
  function Single(): null {
    const read = useCommandRead<{ n: number }>('single-flight', async () => {
      calls += 1;
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      await new Promise<void>((resolve) => { releases.push(resolve); });
      concurrent -= 1;
      return { n: calls };
    });
    useEffect(() => { reload = read.reload; state.held = read.data?.n ?? null; }, [read.reload, read.data]);
    return null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(Single)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  try {
    expect(calls).toBe(1);
    // Two presses while the first read stands: one repeat is owed, and no request is aborted or started beside it.
    await act(async () => { reload?.(); reload?.(); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(calls).toBe(1);
    await act(async () => { releases.shift()?.(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(calls).toBe(2);
    await act(async () => { releases.shift()?.(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(calls).toBe(2);
    expect(peak).toBe(1);
    expect(state.held).toBe(2);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test('a stream that reconnects on its own invalidates no read, and only the scopes its notice names are read', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const seen: { moved?: readonly string[] }[] = [];
  await act(async () => { root.render(createElement(Reader, { onNotice: (notice) => { seen.push(notice as { moved?: readonly string[] }); } })); });
  try {
    const source = FakeSource.all[0]!;
    // The stream's own error is the link's loss; its return is the transport coming back, not the product returning
    // (the review of ALX-2200, finding 9): no read is invalidated, and nothing is read before the opening notice.
    source.emit(JSON.stringify({ revision: '1', catalogue: 'c1', fact: 'f1', run: 'r1' }));
    await act(async () => { source.emitError(); });
    const before = connectionGeneration();
    await act(async () => { reportOnline(); source.emitOpen(); });
    expect(connectionGeneration()).toBe(before);
    expect(seen).toHaveLength(0);
    // The opening notice compares the revisions this tab read: only the scope that moved while the stream was away is read.
    source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f1', run: 'r2' }));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.moved).toEqual(['run']);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test('a failed command refresh keeps its answer and retries on reconnection', async () => {
  let calls = 0;
  let reload: (() => void) | undefined;
  let snapshot: [number | undefined, string | null, boolean] | undefined;
  function CommandSection(): null {
    const read = useCommandRead('retained-answer', async () => {
      calls += 1;
      if (calls === 2) throw new Error('fixture command failure');
      return { count: calls };
    });
    const failed = useCommandRefreshFailure();
    useEffect(() => {
      reload = read.reload;
      snapshot = [read.data?.count, read.error, failed];
    }, [read.data, read.error, read.reload, failed]);
    return null;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => { root.render(createElement(CommandSection)); });
  try {
    expect(snapshot).toEqual([1, null, false]);
    await act(async () => { reload?.(); });
    expect(snapshot).toEqual([1, null, true]);
    await act(async () => {
      reportOffline('offline', { stream: true });
      reportOnline({ revalidate: false });
    });
    expect(snapshot).toEqual([3, null, false]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
