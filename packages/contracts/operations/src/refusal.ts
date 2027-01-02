type Locale = "en" | "ru";

const publicErrorMessages = {
  validation: ["Invalid input", "Некорректные входные данные"],
  owner_id_required: ["Invalid input: ownerId is required", "Некорректные входные данные: укажите ownerId"],
  access_denied: ["Access denied", "Доступ запрещён"],
  source_absolute_path_required: ["An absolute source path is required", "Укажите абсолютный путь к источнику"],
  source_git_url_invalid: ["Invalid Git URL", "Некорректный URL Git-репозитория"],
  source_root_not_allowed: ["The source is outside the allowed roots", "Источник находится вне разрешённых каталогов"],
  source_location_unavailable: ["Source location is unavailable", "Расположение источника недоступно"],
  source_git_root_required: ["Use the root of the Git repository", "Укажите корневой каталог Git-репозитория"],
  source_git_host_not_allowed: ["Git host is not allowed", "Хост Git-репозитория запрещён"],
  agent_changes_must_be_proposed: ["Agent changes must be proposed", "Изменения агента должны быть предложениями"],
  statement_legacy_name: [
    "Statement name requires legacy reconciliation before writing",
    "Перед записью согласуйте имя с прежней записью утверждения",
  ],
  statement_evidence_relation_required: [
    "Use grounded-in relations for evidence",
    "Укажите основание через связь grounded-in",
  ],
  statement_review_session_required: [
    "Review requires an interactive human session",
    "Для проверки утверждения требуется интерактивный сеанс пользователя",
  ],
  statement_review_version_required: [
    "Review requires an authorized participant and the exact statement version",
    "Для проверки нужен уполномоченный участник и точная версия утверждения",
  ],
  statement_language_invalid: ["Invalid statement language tag", "Некорректный языковой тег утверждения"],
  statement_patch_invalid: ["Invalid statement patch", "Некорректное изменение утверждения"],
  statement_key_immutable: [
    "Statement identity fields cannot be changed",
    "Поля, определяющие идентификатор утверждения, менять нельзя",
  ],
  statement_approval_invalid: [
    "Invalid statement approval version",
    "Некорректная версия утверждения при подтверждении",
  ],
  statement_fragment_refs_invalid: [
    "Invalid statement fragment references",
    "Некорректные ссылки на фрагменты в утверждении",
  ],
  statement_reference_unavailable: ["Referenced entity unavailable", "Связанная сущность недоступна"],
  statement_evidence_required: ["Evidence required", "Укажите основание утверждения"],
  statement_evidence_retraction_denied: [
    "Agent cannot retract a source link",
    "Агент не может отозвать ссылку на источник",
  ],
  statement_evidence_source_unavailable: ["Evidence source unavailable", "Источник основания недоступен"],
  statement_evidence_target_person_or_account: [
    "Cannot ground a statement in an account or person; create a quote entity and ground the statement in it",
    "Нельзя обосновывать утверждение аккаунтом или человеком; создайте сущность quote (цитату) и привяжите основание к ней",
  ],
  statement_evidence_target_invalid: [
    "Grounded-in target is not an allowed evidence source",
    "Целевая сущность grounded-in не является допустимым источником свидетельств",
  ],
  block_statement_relation_requires_provider: [
    "Block-owned has-statement relations must be written via block provider",
    "Связь has-statement для блока нужно менять через операции блока",
  ],
  evidence_batch_access_denied: [
    "Evidence batches require an agent with write access",
    "Пакетная запись с основаниями требует агента с правом записи",
  ],
  statement_recheck_invalid: [
    "Invalid statement recheck request",
    "Некорректный запрос на повторную проверку утверждения",
  ],
  statement_grounded_evidence_unknown: ["Unknown grounded evidence", "Основание утверждения не найдено"],
  statement_availability_invalid: ["Invalid statement availability", "Некорректное значение доступности утверждения"],
} as const satisfies Record<string, readonly [string, string]>;

const rollbackMessages = {
  unverified_evidence: ["The write requires verified evidence", "Для записи требуется проверенное основание"],
  stale_fragment_digest: [
    "The evidence refers to an older version of the fragment",
    "Основание относится к прежней версии фрагмента",
  ],
  invalid_target_ref: ["The target reference is invalid", "Некорректная ссылка на целевую сущность"],
  missing_relation: ["A required relation is missing", "Отсутствует обязательная связь"],
  revoked_node: ["The entity was revoked", "Сущность отозвана"],
  edge_blocked: ["The relation is blocked by the graph policy", "Политика графа запрещает эту связь"],
  unconfirmed_statement: ["The statement has no verified source", "У утверждения нет проверенного источника"],
  outside_batch: [
    "This operation is unavailable in an evidence batch",
    "Эта операция недоступна в пакетной записи с основаниями",
  ],
  duplicate_local_label: [
    "Local labels must be unique within a batch",
    "Локальные метки внутри пакета должны быть уникальными",
  ],
  local_label_requires_entity: [
    "A local label must name a written entity",
    "Локальная метка должна указывать на записанную сущность",
  ],
  invalid_local_reference: ["Invalid local reference", "Некорректная локальная ссылка"],
  unresolved_local_reference: [
    "The local reference must point to an earlier labeled write",
    "Локальная ссылка должна указывать на предшествующую запись с меткой",
  ],
  local_reference_type_mismatch: [
    "The local reference has the wrong entity type",
    "Локальная ссылка указывает на сущность другого типа",
  ],
  operation_failed: ["Operation failed", "Не удалось выполнить операцию"],
  rolled_back: ["The write was rolled back", "Запись отменена"],
  unknown: ["The write result is unknown", "Результат записи неизвестен"],
  version: ["The entity version has changed", "Версия сущности изменилась"],
  relations: ["Existing relations prevent the write", "Существующие связи препятствуют записи"],
  placement: ["The requested placement is no longer available", "Указанное место больше недоступно"],
  source: ["The source has changed", "Источник изменился"],
  overlay: ["The overlay has changed", "Наложение изменилось"],
} as const satisfies Record<string, readonly [string, string]>;

const russianValidationReasons: Record<string, string> = {
  required: "отсутствует обязательное поле",
  additionalProperties: "неизвестное поле",
  type: "некорректный тип значения",
  enum: "значение отсутствует в списке допустимых",
  const: "значение не совпадает с обязательным",
  pattern: "значение не соответствует формату",
  minLength: "строка слишком короткая",
  maxLength: "строка слишком длинная",
  minItems: "в массиве слишком мало элементов",
  maxItems: "в массиве слишком много элементов",
  minimum: "значение ниже допустимого минимума",
  maximum: "значение выше допустимого максимума",
  exclusiveMinimum: "значение должно быть больше минимума",
  exclusiveMaximum: "значение должно быть меньше максимума",
  multipleOf: "значение не кратно нужному числу",
};

function localizeValidationIssue(issue: OperationValidationIssue, locale: Locale): OperationValidationIssue {
  if (locale === "en") return issue;
  const reason = Object.hasOwn(russianValidationReasons, issue.code)
    ? (russianValidationReasons[issue.code] ?? "значение не соответствует схеме")
    : "значение не соответствует схеме";
  return { ...issue, message: `${issue.path}: ${reason}` };
}

export function operationLocale(preferences: string | null): Locale {
  const languages = (preferences ?? "").split(",").map((entry) => {
    const [tag = "", weight] = entry.trim().split(";");
    const language = tag
      .trim()
      .toLowerCase()
      .split(/[-_.@]/)[0];
    return { language, priority: weight === undefined ? 1 : Number(weight.trim().replace(/^q=/, "")) };
  });
  const supported = languages
    .filter(({ language, priority }) => (language === "ru" || language === "en") && priority > 0 && priority <= 1)
    .sort((a, b) => b.priority - a.priority);
  return supported[0]?.language === "ru" ? "ru" : "en";
}

type RefusalValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly RefusalValue[]
  | { readonly [key: string]: RefusalValue };
type RefusalRecord = Record<string, RefusalValue>;

function translate(messages: Record<string, readonly [string, string]>, code: RefusalValue, locale: Locale) {
  if (typeof code !== "string" || !Object.hasOwn(messages, code)) return undefined;
  return messages[code]?.[locale === "ru" ? 1 : 0];
}

function publicErrorMessage(code: keyof typeof publicErrorMessages, locale: Locale = "en") {
  return publicErrorMessages[code][locale === "ru" ? 1 : 0];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function explainGap(entry: RefusalValue, locale: Locale) {
  const gap = record(entry);
  const message = translate(rollbackMessages, gap?.["code"] as RefusalValue, locale);
  return gap && message ? { ...gap, message } : entry;
}

function rollbackCode(value: RefusalRecord, gaps: readonly RefusalValue[], locale: Locale) {
  for (const entry of gaps) {
    const code = record(entry)?.["code"] as RefusalValue;
    if (translate(rollbackMessages, code, locale)) return code;
  }
  return value["conflict"] ?? value["reason"] ?? value["code"];
}

function explainRollback(value: Record<string, unknown>, locale: Locale) {
  const gaps = Array.isArray(value["gaps"]) ? (value["gaps"] as RefusalValue[]) : undefined;
  const code = rollbackCode(value as RefusalRecord, gaps ?? [], locale);
  const message = translate(rollbackMessages, code, locale) ?? translate(publicErrorMessages, code, locale);
  const issues = value["code"] === "validation" ? localizedValidationIssues(value, locale) : undefined;
  return {
    ...value,
    ...(gaps && { gaps: gaps.map((gap) => explainGap(gap, locale)) }),
    ...(message && { message }),
    ...(issues && { issues }),
  };
}

export function isWriteVersionConflict(output: unknown): boolean {
  const result = record(output);
  return result?.["outcome"] === "rolled_back" && result["conflict"] === "version";
}

/** Add display copy to existing graph rollback diagnostics without changing their machine-readable fields. */
export function localizeWriteRefusal(output: unknown, locale: Locale): unknown {
  const result = record(output);
  if (result?.["outcome"] !== "rolled_back") return output;
  const failure = record(result["failure"]);
  return failure ? { ...result, failure: explainRollback(failure, locale) } : explainRollback(result, locale);
}

export type OperationErrorCode = keyof typeof publicErrorMessages;

export function isOperationErrorCode(value: unknown): value is OperationErrorCode {
  return typeof value === "string" && Object.hasOwn(publicErrorMessages, value);
}

export function readOperationErrorCode(error: unknown): OperationErrorCode | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return isOperationErrorCode(code) ? code : undefined;
}

export interface OperationValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly expected?: string;
  readonly received?: string;
  readonly message: string;
  readonly fix: string;
}
const rollbackIssues = new WeakMap<object, Readonly<OperationValidationIssue>>();
const callerValidationIssues = new WeakMap<object, readonly OperationValidationIssue[]>();
const CALLER_ISSUES_SYMBOL = Symbol.for("madarch.callerValidationIssues");

function readSafeIssues(raw: unknown): readonly OperationValidationIssue[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const issues = raw
    .slice(0, MAX_VALIDATION_ISSUES)
    .map((item) => readIssue(item as RefusalValue))
    .filter((issue): issue is OperationValidationIssue => issue !== undefined);
  return issues.length ? Object.freeze(issues.map((issue) => Object.freeze(issue))) : undefined;
}

export function attachCallerValidationIssues<T extends object>(
  target: T,
  issues: readonly OperationValidationIssue[],
): T {
  const safe = readSafeIssues(issues);
  if (safe) callerValidationIssues.set(target, safe);
  return target;
}

export function readCallerValidationIssues(error: unknown): readonly OperationValidationIssue[] | undefined {
  if (!error || typeof error !== "object") return undefined;
  const mapped = callerValidationIssues.get(error);
  if (mapped) return mapped;
  const fromSymbol = readSafeIssues((error as Record<symbol, unknown>)[CALLER_ISSUES_SYMBOL]);
  return fromSymbol ?? readOperationValidationIssues(error);
}

export function withRollbackValidation<T extends object>(result: T, issue: OperationValidationIssue): T {
  rollbackIssues.set(result, Object.freeze({ ...issue }));
  return result;
}

export function readRollbackValidation(result: unknown): Readonly<OperationValidationIssue> | undefined {
  return result && typeof result === "object" ? rollbackIssues.get(result) : undefined;
}

const MAX_VALIDATION_ISSUES = 20;
const MAX_ISSUE_TEXT = 240;
function safeIssueText(value: RefusalValue): string | undefined {
  return typeof value === "string" && value.trim() ? value.slice(0, MAX_ISSUE_TEXT) : undefined;
}
function optionalIssueFields(raw: RefusalRecord): Pick<OperationValidationIssue, "expected" | "received"> {
  const expected = safeIssueText(raw.expected);
  const received = safeIssueText(raw.received);
  const result: { expected?: string; received?: string } = {};
  if (expected) result.expected = expected;
  if (received) result.received = received;
  return result;
}
function readIssue(value: RefusalValue): OperationValidationIssue | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as RefusalRecord;
  const [path, code, message, fix] = [raw.path, raw.code, raw.message, raw.fix].map(safeIssueText);
  if (!path || !code || !message || !fix) return undefined;
  return { path, code, message, fix, ...optionalIssueFields(raw) };
}
export function readOperationValidationIssues(error: unknown): readonly OperationValidationIssue[] | undefined {
  if (!error || typeof error !== "object" || !("issues" in error)) return undefined;
  const raw = (error as { issues?: unknown }).issues;
  if (!Array.isArray(raw)) return undefined;
  const issues = raw
    .slice(0, MAX_VALIDATION_ISSUES)
    .map((item) => readIssue(item as RefusalValue))
    .filter((issue): issue is OperationValidationIssue => issue !== undefined);
  return issues.length ? Object.freeze(issues.map((issue) => Object.freeze(issue))) : undefined;
}

/** Only a fixed code and safe validation diagnostics cross the public operation boundary. */
export class PublicOperationError extends Error {
  readonly issues?: readonly OperationValidationIssue[];
  constructor(
    readonly code: OperationErrorCode,
    message: string = isOperationErrorCode(code) ? publicErrorMessage(code) : "Operation failed",
    issues?: readonly OperationValidationIssue[],
  ) {
    super(message);
    const safe = readOperationValidationIssues({ issues });
    if (safe) this.issues = safe;
  }
}

function localizedValidationIssues(error: unknown, locale: Locale) {
  return readOperationValidationIssues(error)?.map((issue) => localizeValidationIssue(issue, locale));
}

export function publicOperationFailure(error: unknown, locale: Locale = "en") {
  if (!(error instanceof PublicOperationError) || !isOperationErrorCode(error.code)) return undefined;
  const { code } = error;
  const issues = code === "validation" ? localizedValidationIssues(error, locale) : undefined;
  const message = publicErrorMessage(code, locale);
  const details = issues && [...new Set(issues.map((issue) => issue.message))].join("; ");
  return { error: details ? `${message}: ${details}` : message, code, ...(issues && { issues }) };
}
