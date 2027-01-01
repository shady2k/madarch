import type { Disposable } from "@madarch/plugin-api";

export type ErrorValue =
  | Error
  | string
  | number
  | boolean
  | null
  | undefined
  | { readonly message?: string; readonly code?: string | number };

export async function record(run: Disposable, errors: ErrorValue[]): Promise<void> {
  try {
    await run();
  } catch (error) {
    errors.push(error as ErrorValue);
    throw error;
  }
}
export function tracked(
  effect: (setup: () => Disposable | Promise<Disposable>) => Disposable,
  setup: () => Disposable | Promise<Disposable>,
  errors: ErrorValue[],
): Disposable {
  let cleanup: Promise<void> | undefined;
  let requested: Promise<void> | undefined;
  const wrap =
    (release: Disposable): Disposable =>
    () =>
      (cleanup ??= record(release, errors));
  const dispose = effect(() => {
    const result = setup();
    return result instanceof Promise ? result.then(wrap) : wrap(result);
  });
  return () => (requested ??= Promise.resolve(dispose()).then(() => cleanup));
}
