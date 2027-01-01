type ValidatorPrimitive = string | number | boolean | null | undefined;
type ValidatorValue =
  | ValidatorPrimitive
  | readonly ValidatorValue[]
  | { readonly [key: string]: ValidatorValue };
export const validators: ReadonlyMap<string, (input: ValidatorValue) => boolean>;
