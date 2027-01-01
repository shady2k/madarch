type ReactPropsKey = `__reactProps$${string}`;
type InputProps = {
  onChange?: (event: { target: HTMLInputElement; currentTarget: HTMLInputElement }) => void;
};

export function reactInputProps(input: HTMLInputElement): InputProps | undefined {
  const key = Object.keys(input).find((value): value is ReactPropsKey => value.startsWith("__reactProps$"));
  return key ? (input as HTMLInputElement & Partial<Record<ReactPropsKey, InputProps>>)[key] : undefined;
}
