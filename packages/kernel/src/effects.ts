import type { Disposable } from "@madarch/plugin-api";

export async function record(run: Disposable, errors: unknown[]): Promise<void> {
  try {
    await run();
  } catch (error) {
    errors.push(error);
    throw error;
  }
}
export function tracked(
  effect: (setup: () => Disposable | Promise<Disposable>) => Disposable,
  setup: () => Disposable | Promise<Disposable>,
  errors: unknown[],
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
