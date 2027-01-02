import assert from "node:assert/strict";
import { test } from "node:test";
import { proposedStatementName, publicGraphTitle } from "../packages/contracts/graph/src/statement-name.ts";

const HEX = "1d101dd954ed5d40b5cf";
const DIGEST = `${HEX}00000000000000000000000000000000000000000000`;

void test("publicGraphTitle keeps short statement text without ellipsis or digest suffix", () => {
  const name = proposedStatementName("Billing Core", DIGEST);
  assert.equal(name, `Billing Core (${HEX})`);
  assert.equal(publicGraphTitle("statement", name), "Billing Core");
  assert.equal(publicGraphTitle("statement", name, "Billing Core"), "Billing Core");
});

void test("publicGraphTitle does not strip hex suffix from non-statement entities", () => {
  const raw = `Task title (${HEX})`;
  assert.equal(publicGraphTitle("task", raw), raw);
});

void test("proposedStatementName cuts at word boundary with ellipsis and strips dangling quote/bracket", () => {
  const text1 = "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и «Результат» операции";
  const name1 = proposedStatementName(text1, DIGEST);
  assert.equal(name1, `Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и… (${HEX})`);
  assert.equal(
    publicGraphTitle("statement", name1),
    "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и…",
  );

  const text2 = "Поле всегда должно быть заполнено существенным (обязательным) значением и проверяться сервером";
  const name2 = proposedStatementName(text2, DIGEST);
  assert.ok(name2.endsWith(`… (${HEX})`));
  assert.doesNotMatch(publicGraphTitle("statement", name2), /\($/);

  const text3 = "Подпись утверждения должна оставаться читаемой и аккуратной, и пользователь никогда не видит хэш";
  const name3 = proposedStatementName(text3, DIGEST);
  assert.doesNotMatch(publicGraphTitle("statement", name3), /никог…$/);
  assert.ok(publicGraphTitle("statement", name3).endsWith("…"));
});

void test("publicGraphTitle cleans legacy 80-grapheme hard-cut statement summary without text", () => {
  const legacy = `Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и «Ре (${HEX})`;
  assert.equal(
    publicGraphTitle("statement", legacy),
    "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и…",
  );
  const legacyParen = `${"а".repeat(64)} существенным ( (${HEX})`;
  assert.equal(publicGraphTitle("statement", legacyParen), `${"а".repeat(64)} существенным…`);
});

void test("excerpt leaves exact 80-grapheme text untouched and falls back cleanly on single long token", () => {
  const exact = "a".repeat(80);
  assert.equal(proposedStatementName(exact, DIGEST), `${exact} (${HEX})`);
  assert.equal(publicGraphTitle("statement", `${exact} (${HEX})`, exact), exact);

  const longToken = "x".repeat(95);
  assert.equal(proposedStatementName(longToken, DIGEST), `${"x".repeat(80)}… (${HEX})`);
});
