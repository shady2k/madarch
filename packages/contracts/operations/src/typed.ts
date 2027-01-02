import type { OperationContext, OperationSpec, Operations } from "./index.ts";

type InputDecoder<In> = (raw: Parameters<OperationSpec["handler"]>[0]) => In;
type OutputDecoder<Out> = (raw: Awaited<ReturnType<Operations["invoke"]>>) => Out;

export type OperationImplementation<In, Out> = Omit<OperationSpec, "name" | "handler"> & {
  readonly parseInput: InputDecoder<In>;
  readonly handler: (input: In, context: OperationContext) => Promise<Out>;
};

export interface TypedOperation<In, Out> {
  readonly name: string;
  readonly implement: (implementation: OperationImplementation<In, Out>) => OperationSpec;
  readonly call: (operations: Pick<Operations, "invoke">, input: In, signal?: AbortSignal) => Promise<Out>;
}

/** Pair a registered name with the same input and output types on both sides of the operation boundary. */
export function defineOperation<In, Out>(name: string, parseOutput: OutputDecoder<Out>): TypedOperation<In, Out> {
  const descriptor: TypedOperation<In, Out> = {
    name,
    implement: ({ parseInput, handler, ...spec }) => ({
      ...spec,
      name,
      handler: async (raw, context) => handler(parseInput(raw), context),
    }),
    call: async (operations, input, signal) => parseOutput(await operations.invoke(name, input, signal)),
  };
  return Object.freeze(descriptor);
}
