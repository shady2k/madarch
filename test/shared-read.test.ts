/**
 * One calculation, several readers (ALX-2100). The Problems listing is collected once for every reader that asks for it,
 * but its readers are not one reader: a page another tab closed leaves its own wait, and the listing still answers the
 * tab that is open. The walk ends with the last reader, never with the first one.
 */
import { expect, test } from 'bun:test';
import { sharedRead } from '../src/knowledge/shared-read.js';

/** A walk that answers when the test says so, and ends at the abort it is given. */
const held = (): { work: (leaving: AbortSignal) => Promise<string>; answer: (value: string) => void; leaving: () => AbortSignal } => {
  let answer!: (value: string) => void;
  let leaving!: AbortSignal;
  return {
    work: async (signal) => {
      leaving = signal;
      return await new Promise<string>((resolve, reject) => {
        answer = resolve;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    answer: (value: string) => { answer(value); },
    leaving: () => leaving,
  };
};

const failureOf = async <T>(promise: Promise<T>): Promise<unknown> => await promise.then(() => undefined, (error: unknown) => error);

test('the first reader that leaves ends only its own wait, and the walk still answers the reader that stayed', async () => {
  const walk = held();
  const read = sharedRead(walk.work);
  const leaving = new AbortController();
  const gone = read.join(leaving.signal);
  const stayed = read.join();
  leaving.abort(new Error('the page was closed'));
  expect(await failureOf(gone)).toBeInstanceOf(Error);
  // The walk was not ended by a reader that left while another still waits for it.
  expect(walk.leaving().aborted).toBe(false);
  expect(read.acceptsReaders).toBe(true);
  walk.answer('the listing');
  expect(await stayed).toBe('the listing');
});

test('the other order: the reader that stays leaves last, and the walk ends with it', async () => {
  const walk = held();
  const read = sharedRead(walk.work);
  const first = new AbortController();
  const firstWait = read.join(first.signal);
  const second = new AbortController();
  const secondWait = read.join(second.signal);
  first.abort(new Error('the first page was closed'));
  expect(await failureOf(firstWait)).toBeInstanceOf(Error);
  expect(walk.leaving().aborted).toBe(false);
  second.abort(new Error('the second page was closed'));
  // The next request cannot use this flight, even before its underlying work settles.
  expect(read.acceptsReaders).toBe(false);
  expect(await failureOf(secondWait)).toBeInstanceOf(Error);
  // The last reader left: nothing waits for the walk any more, so it ends instead of holding the store's connections.
  expect(walk.leaving().aborted).toBe(true);
  expect(await failureOf(read.promise)).toBeInstanceOf(Error);
});

test('a reader that asks after the answer gets the answer', async () => {
  const walk = held();
  const read = sharedRead(walk.work);
  const first = read.join();
  walk.answer('the listing');
  expect(await first).toBe('the listing');
  expect(await read.join(new AbortController().signal)).toBe('the listing');
});

test('a walk a reset ends ends though readers still wait', async () => {
  const walk = held();
  const read = sharedRead(walk.work);
  const waiting = read.join();
  read.cancel(new Error('the store this listing read is being started over'));
  expect(walk.leaving().aborted).toBe(true);
  expect(await failureOf(waiting)).toBeInstanceOf(Error);
});
