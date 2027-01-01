import {
  type DispatchField,
  type OperationDispatch,
  type UiChoiceMenuProps,
  jsonObject,
  type JsonValue,
} from "@madarch/contract-ui";
import type { Row } from "./rows.tsx";

type Json = JsonValue | undefined;

export const fieldValue = (input: Json, path: readonly string[]): Json =>
  path.reduce<Json>((value, key) => jsonObject(value)?.[key], input);

const own = (row: Row | undefined, key: string) => (row && Object.hasOwn(row, key) ? row[key] : undefined);
function without(row: Row, key: string): Row {
  return Object.fromEntries(Object.entries(row).filter(([name]) => name !== key));
}
export function setField(input: Json, path: readonly string[], value: Json): Row {
  const [key, ...rest] = path;
  if (!key) return jsonObject(input) ?? {};
  const row = jsonObject(input) ?? {};
  if (!rest.length) return value === undefined ? without(row, key) : { ...row, [key]: value };
  const child = setField(own(row, key), rest, value);
  if (value === undefined && Object.keys(child).length === 0) return without(row, key);
  return { ...row, [key]: child };
}
function clearField(input: Row, [key, ...rest]: readonly string[]): Row {
  if (!key || !Object.hasOwn(input, key)) return input;
  if (!rest.length) return without(input, key);
  const child = jsonObject(input[key]);
  if (!child) return input;
  const nextChild = clearField(child, rest);
  if (Object.keys(nextChild).length > 0) return { ...input, [key]: nextChild };
  return without(input, key);
}
export function conditionMatches(condition: NonNullable<DispatchField["when"]>, input: Json): boolean {
  const value = fieldValue(input, condition.path);
  return Array.isArray(value) ? value.includes(condition.contains) : value === condition.contains;
}
export function fieldVisible(field: DispatchField, input: Json): boolean {
  return !field.when || conditionMatches(field.when, input);
}
export function pruneHiddenInput(schema: OperationDispatch, input: Row): Row {
  let next = input;
  for (const field of schema.fields) {
    if (fieldVisible(field, next) || fieldValue(next, field.path) === undefined) continue;
    next = clearField(next, field.path);
  }
  return next;
}
export function applyDefaults(schema: OperationDispatch, input: Row): Row {
  let next = input;
  for (const field of schema.fields) {
    if (field.type !== "choice-list" || field.defaultValue === undefined) continue;
    if (!fieldVisible(field, next) || fieldValue(next, field.path) !== undefined) continue;
    next = setField(next, field.path, [...field.defaultValue]);
  }
  return next;
}
export function normalizeNumberInput(raw: string): number | string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return raw;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : raw;
}
type NumberField = Extract<DispatchField, { readonly type: "number" }>;
function withinBounds(field: NumberField, value: number): boolean {
  const aboveMin = field.min === undefined || value >= field.min;
  const belowMax = field.max === undefined || value <= field.max;
  return aboveMin && belowMax;
}
export function validNumberField(field: DispatchField, value: Json): boolean {
  if (field.type !== "number" || value === undefined || value === "") return true;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return false;
  return withinBounds(field, value);
}
export type FieldMeta = {
  readonly placeholder?: string | undefined;
  readonly hint?: string | undefined;
  readonly error?: string | undefined;
  readonly required?: boolean | undefined;
};
export function optionalFieldProps(meta: FieldMeta) {
  return {
    ...(meta.placeholder !== undefined ? { placeholder: meta.placeholder } : {}),
    ...(meta.hint !== undefined ? { hint: meta.hint } : {}),
    ...(meta.error !== undefined ? { error: meta.error } : {}),
    ...(meta.required ? { required: true } : {}),
  };
}
export type ChoiceOptions = UiChoiceMenuProps["options"];
export const choiceOptions = (
  options: readonly { readonly value: string; readonly label: string }[],
  title: (key: string) => string,
): ChoiceOptions => options.map((option) => ({ value: option.value, label: title(option.label) }));
