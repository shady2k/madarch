/**
 * The compiler is the outer wall of the UI Kit boundary; gate 8
 * (`scripts/check/architecture/gates.ts`) is the inner one. `Card` publishes neither `className`
 * nor `style`, so `tsc` refuses page styling whether it is written on the element or spread from
 * an object — the spread shape a static gate cannot always read. Each `@ts-expect-error` fails the
 * moment the compiler stops refusing, so the contract is checked rather than described.
 */
import { expect, test } from 'bun:test';
import { Card } from './card.js';

const look = { className: 'p-9' };

test('a card refuses page styling, written on the element or spread from an object', () => {
  const refused = [
    // @ts-expect-error Card refuses className: the kit's variants carry the styling.
    <Card className="p-9" />,
    // @ts-expect-error Card refuses style: the kit's variants carry the styling.
    <Card style={{ color: 'red' }} />,
    // @ts-expect-error Card refuses a className spread from an object literal.
    <Card {...{ className: 'p-9' }} />,
    // @ts-expect-error Card refuses a style spread from an object literal.
    <Card {...{ style: { color: 'red' } }} />,
    // @ts-expect-error Card refuses a className spread from a local constant.
    <Card {...look} />,
  ];
  expect(refused).toHaveLength(5);
});

test('the props the kit does offer still type-check', () => {
  expect(<Card floating />).toBeDefined();
});
