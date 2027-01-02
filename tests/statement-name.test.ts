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

void test("proposedStatementName preserves legacy 80-grapheme key format for stable identity", () => {
  const text = "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и «Результат» операции";
  assert.equal(
    proposedStatementName(text, DIGEST),
    `Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и «Ре (${HEX})`,
  );
});

void test("publicGraphTitle cuts long statement text at word boundary with ellipsis and strips dangling quote/bracket", () => {
  const text1 = "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и «Результат» операции";
  const name1 = proposedStatementName(text1, DIGEST);
  assert.equal(
    publicGraphTitle("statement", name1, text1),
    "Таблица «События» отображает 8 колонок с разделением «Событие», «Операция» и…",
  );

  const text2 = "Поле всегда должно быть заполнено существенным (обязательным) значением и проверяться сервером";
  const name2 = proposedStatementName(text2, DIGEST);
  const label2 = publicGraphTitle("statement", name2, text2);
  assert.ok(label2.endsWith("…"));
  assert.doesNotMatch(label2, /\(…$/);

  const text3 = "Подпись утверждения должна оставаться читаемой и аккуратной, и пользователь никогда не видит хэш";
  const name3 = proposedStatementName(text3, DIGEST);
  const label3 = publicGraphTitle("statement", name3, text3);
  assert.doesNotMatch(label3, /никог…$/);
  assert.ok(label3.endsWith("…"));
});

void test("publicGraphTitle without text strips only digest suffix and never drops a full word from an 80-grapheme title", () => {
  const exact80 = `${"а".repeat(75)} итог`;
  assert.equal(exact80.length, 80);
  const name = proposedStatementName(exact80, DIGEST);
  assert.equal(publicGraphTitle("statement", name), exact80);
  assert.equal(publicGraphTitle("statement", name, exact80), exact80);
});

void test("publicGraphTitle keeps complete word when punctuation immediately follows the 80th grapheme", () => {
  const prefix = `${"а".repeat(74)} слово`;
  assert.equal(prefix.length, 80);
  const full = `${prefix}, затем продолжение текста`;
  const name = proposedStatementName(full, DIGEST);
  assert.equal(publicGraphTitle("statement", name, full), `${prefix}…`);
});

void test("publicGraphTitle with text leaves exact 80-grapheme text untouched and falls back cleanly on single long token", () => {
  const exact = "a".repeat(80);
  assert.equal(proposedStatementName(exact, DIGEST), `${exact} (${HEX})`);
  assert.equal(publicGraphTitle("statement", `${exact} (${HEX})`, exact), exact);

  const longToken = "x".repeat(95);
  assert.equal(proposedStatementName(longToken, DIGEST), `${"x".repeat(80)} (${HEX})`);
  assert.equal(
    publicGraphTitle("statement", proposedStatementName(longToken, DIGEST), longToken),
    `${"x".repeat(80)}…`,
  );
});
