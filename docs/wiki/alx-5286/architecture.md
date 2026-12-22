**Срез:** ветка `work/kernel-v2-stand`, коммит [`6e42c17a49cfcd5672a07f84efe921750e16e406`](https://github.com/shady2k/madarch/commit/6e42c17a49cfcd5672a07f84efe921750e16e406). Схема: сущность графа `dgm-kernel-v2-plugin-boundaries` («Карта архитектуры kernel-v2: слои и контракты», обновлена под этот срез) — связана с этим документом и ключевыми компонентами.

## Назначение и главный инвариант

`madarch` собран как микроядро композиции и набор независимых плагинов. Микроядро не знает о предметной области, графе, веб-сервере или типах сущностей. Плагины взаимодействуют только через публичные контракты из `packages/contracts/*`, а конкретные реализации подключаются в единственной точке композиции — `apps/madarch`. Это закреплено в ADR-0003 («Всё в madarch является плагинами; публичный контракт отделён от реализации»).

Плагин объявляет в манифесте `requires`/`optional`/`provides`, а хост выдаёт ему только разрешённые сервисы (capability grants). Прямые импорты между плагинами и обход контрактов запрещены гейтами (`gates/policy.ts`, `.dependency-cruiser.cjs`).

## 1. Микроядро и SDK плагинов

- **`packages/kernel`** — минимальное ядро композиции и времени жизни. Модули: `composition.ts`, `activation.ts`, `supervisor.ts`, `lifecycle.ts`, `effects.ts`, `capabilities.ts`, `observability.ts`, `tracing.ts`, `bootstrap.ts`, `health.ts`. Ядро отвечает за порядок активации/остановки плагинов, выдачу сервисов по capability grants, структурированные логи и трассировку (`AsyncLocalStorage`, `SpanContext`). В ядре нет `ajv`/TypeBox и предметных сервисов; потолок — 999 LOC в 10 файлах (включая `effects.ts`), не более 180 строк на файл. Точка перехвата вызовов для модели доверия описана в ADR-0009.
- **`packages/plugin-api`** — публичный SDK для авторов плагинов (`packages/plugin-api/src/index.ts`): `Plugin`, `PluginManifest`, `PluginContext`, `ServiceToken<T>`, `Disposable`, `Migration`, `Logger`, `ExtensionPoint`. Плагин отдаёт `manifest` и `setup(ctx)`; через `ctx.get(token)` получает зависимости, через `ctx.provide(token, value)` публикует сервис, через `ctx.effect(...)` регистрирует очистку. Тип `Plugin` не зависит от конкретных контрактов — только от SDK.

## 2. Публичные контракты (`packages/contracts/*`)

Контракт — это TypeScript-интерфейсы и DI-токены сервисов (`ServiceToken`), без реализации и без импорта плагинов. Текущий срез содержит 16 пакетов:

| Пакет | Токены и смысл |
| --- | --- |
| `@madarch/contract-storage` | `storage` (`Storage`): `transaction(signal, (tx, handle) => work)` с исходами `committed`/`rolled_back`/`unknown`, `tx.query` только параметризованно, `outbox`, `eventLog`, `migrate(id, checksum, work)`. В `storage` передаётся символ-хэндл транзакции, а не объект SQL-транзакции. |
| `@madarch/contract-graph` | `graph` (`Graph`: `apply`/`read`, `countNodes?`, `listEvents?`) и `graph.storage` (`GraphStorage`: транзакции и чтение обоснований). `Scope { graphId, subject, revision }` — граница изоляции; факты хранятся как justifications с `validFrom`/`revokedAt`. |
| `@madarch/contract-operations` | `operations`, `operations.scoped`, `operations.registry`; типы `OperationSpec` (имя, описание, permission, `mode: read|write`, `inputSchema`, `handler`), `OperationContext` (`principal`, `workspaceId`, `revision`, `opaque`, `signal`), `RunPrincipal` и `RuleAuthority` для делегированных запусков. |
| `@madarch/contract-ai` | `ai.store` (`AiStore`: политики, резервы и расчёт бюджетов), `ai.for(id)` (`Ai`: открытие сессии), `ai.provider(id)` (`AiProvider`), типы `AiPolicy`, `AiBudget`, `AiUsage`, `RunPrincipal`. |
| `@madarch/contract-ui` | Контракт UI Kit: `uiPlugin`, токены UI-модулей, страницы, узлы, компоненты, `cn`, `readProvenance`/`provenanceProps`, тема. Прикладные представления не изобретают базовые компоненты, а собираются из UI Kit. |
| `@madarch/contract-event-log` | `eventLog` — добавление и чтение событий (`madarch_events`). |
| `@madarch/contract-queue` | `queue` — очередь доставок, `platformEvents` — платформенные события. |
| `@madarch/contract-automation` | `automationStore` и `automationRuntime` — правила, запуски и прогресс автоматизаций. |
| `@madarch/contract-fill` | `fill` — сценарии заполнения (`fill.plan`/`fill.run`), производители и источники. |
| `@madarch/contract-operation-receipt` | `operationReceipts` (`operations.receipts`) — квитанции операций. |
| `@madarch/contract-renderer` | `renderer`, `renderer.mermaid`, `renderer.likec4`, `renderer.archify`. |
| `@madarch/contract-network` | `network` — исходящие HTTP-вызовы/webhooks через единый шлюз. |
| `@madarch/contract-i18n`, `@madarch/contract-localization` | Локализация UI и `localizationAssets`. |
| `@madarch/contract-marketplace` | `marketplaceCatalog` — каталог плагинов/источников. |
| `@madarch/contract-source` | `source.git`, `source.worktree` — снимки исходников для заполнения. |

Утверждены, но ещё не присутствуют в срезе `6e42c17a4` (целевые контракты; см. ADR-0008, ADR-0009):

- **`@madarch/contract-auth`** (`ALX-5284`) — `auth` (`Auth.authenticate(credential, audience, signal)` и операции входа/выдачи/спаривания/отзыва) и `authStore` (`AuthStore`: доменные методы хранения без SQL/`storage`/`pg`). Появится в `packages/contracts/auth`.
- **`@madarch/contract-mcp`** (`ALX-5285`) — `mcp.http.handle(request, scopedOps)` для Streamable HTTP `/mcp`.

Вспомогательные библиотеки вне `contracts`: `packages/operation-spec` (валидация и компиляция `OperationSpec` при регистрации), `packages/operation-scope` (проверка области прав, редактирование безопасных аргументов, `clientHost`/`clientOperation`), `packages/entity-runtime` (общий рантайм сущностей-плагинов), `packages/graph-query` (прогрессивные чтения и `snapshotOf`), `packages/fill-plan`, `packages/ai-run-support`.

## 3. Слои плагинов

### Хранилище: `plugins/storage/*` и очередь

- **`plugins/storage/postgres`** — единственный владелец пула `pg` и сервиса `storage`. Создаёт служебные таблицы `madarch_migrations`, `madarch_outbox`, `madarch_events` (журнал событий). Остальные плагины получают доступ к PostgreSQL только через `storage` и не импортируют `pg`.
- **`plugins/storage/graph`** — реализация `GraphStorage` поверх PostgreSQL (единственный владелец таблиц графа: `madarch_graph_justifications`, `madarch_graph_receipts`, `madarch_graph_revisions`, миграции `graph.v1.schema.1` и последующие). Требует `storage` (и `queue` для событий автоматизаций), предоставляет `graph.storage`.
- **`plugins/storage/ai`** — единственный владелец таблиц `ai_workspace_policies` и `ai_budget_reservations` (миграция `ai_storage_v1`), публикует `ai.store`.
- **`plugins/storage/automation`** — единственный владелец таблиц `automation_rules`, `automation_runs`, `automation_progress` (миграция `automation_storage_v1`), публикует `automation.storage`.
- **`plugins/storage/operation-receipts`** — конвертирует квитанцию операции в событие `operation.receipt` и добавляет через `eventLog` в `madarch_events`.
- **`plugins/queue/pg-boss`** — очередь на PostgreSQL (pg-boss) поверх того же экземпляра БД; реализует только `queue` (отдельного пула и брокера нет).
- **`plugins/storage/auth`** *(план `ALX-5284`/`ALX-5285`)* — будущий единственный владелец таблиц `auth_*`, миграций `auth.storage.001`/`auth.storage.002` и параметризованного SQL в `plugins/storage/auth/src/statements.ts`. Требует `storage`, публикует `authStore`; остальные модули не читают `auth_*` напрямую.

Каждый домен хранит своё оперативное состояние в собственных таблицах и владеет его SQL. Прямая межплановая запись в чужие таблицы запрещена.

### Данные графа: `plugins/data/*`

- **`plugins/data/graph`** — плагин `system.graph`: берёт `graph.storage`, публикует `graph` (`Graph`) для операций и сущностей. Здесь сосредоточены правила доступа к фактам графа и границы `Scope`.
- **`plugins/data/graph-operations`** — набор прогрессивных операций `graph.*`: `graph.read`, `graph.counts`, `graph.apply`, `graph.schema`, `graph.search`, `graph.show`, `graph.text` (поиск/просмотр/текст — через `@madarch/graph-query`); также регистрирует события-операции (`events-operations`). Курсоры привязаны к `graphId`/`subject`/`revision` и инвалидируются при изменении прав.

### Авторизация: `plugins/auth/*`

- **`plugins/auth/local`** *(план `ALX-5284`/`ALX-5285`)* — только правила входа, выдачи, спаривания, проверки и отзыва прав. Требует `authStore` (НЕ `storage`), публикует `auth` и операции `auth.*`. Запрещены импорт `@madarch/contract-storage`, разрешения на `storage`/`pg`, SQL и файл `statements.ts`. Подробности — в ADR-0008.

### Платформа: `plugins/platform/*`

- **`plugins/platform/operations`** — реестр операций и диспетчер `Operations`: регистрирует `OperationProvider` владельцев, проверяет permission/область, вызывает обработчики, возвращает квитанции.
- **`plugins/platform/events`** — публикует сервис `events` (`platformEvents`) поверх `queue`: подписки, `emit` и `stage` доставок.
- **`plugins/platform/automation`** — исполнение правил автоматизации; требует `automationStore`, `queue` и (для запуска операций) `scopedOperations`, пишет прогресс и квитанции.
- **`plugins/platform/fill`** — планирование и выполнение заполнения (`fill.*`); объединяет детерминированных производителей и агента, передаёт агенту только разрешённые `graph.read/search` инструменты.
- **`plugins/platform/ai`** — платформенный слой ИИ: открывает сессии провайдеров, ведёт бюджеты/резервы, контролирует отмену и права запуска через `@madarch/contract-ai`; провайдер `ai.provider("acp")` поставляет плагин `plugins/ai/acp` через тот же контракт.
- **`plugins/ai/acp`** — драйвер `AiProvider` `ai.provider("acp")` (`@madarch/plugin-ai-acp`, `madarch.id: "ai.acp"`): профили ACP из `MADARCH_AI_PROFILES`, запуск процесса, сессия и MCP-мост. Подключается в `apps/madarch/src/ai.ts` при заданных профилях и потребляется через `@madarch/contract-ai`.
- **`plugins/platform/translation`** — перевод полей графа и UI-каталогов с глоссарием и проверкой плейсхолдеров; использует `@madarch/contract-ai`.
- **`plugins/platform/marketplace`, `workspace`, `network`, `i18n`, `telemetry`, `source-excerpt`** — каталог плагинов, реестр пространств, сетевой шлюз, локализация, телеметрия, выдержки исходников.
- **`plugins/platform/contract-validator`** *(план `ALX-5303`)* — системный плагин строгой валидации контрактов в режимах `strict`/`boundary`; политика доверия и fail-closed закреплены в ADR-0009.

### Интерфейсы: `plugins/interface/*`

- **`plugins/interface/web`** — HTTP-сервер и шлюз браузера (`Bun.serve`): отдаёт UI, `/api/operations`, `/api/operations/invoke`, локали и события; в перспективе `ALX-5284`/`ALX-5285` добавит сессии/CSRF и `POST /mcp`.
- **`plugins/interface/cli`** — CLI на `commander`: `status`, `list`, `describe`, `invoke`, `connect`, `mcp` (stdio), `agent-guide`, команды чтения графа; в `ALX-5284` добавит `login` и импорт Bearer-токена.
- **`plugins/interface/mcp`** — MCP-сервер (сейчас stdio JSON-RPC с инструментами `list`/`call`); в `ALX-5285` получит Streamable HTTP `/mcp` и OAuth 2.1.
- **`plugins/interface/webhooks`** — приём и обработка входящих webhooks через `network`.

### Сущности, представления и UI Kit: `plugins/entity/*`, `plugins/view/*`, `plugins/ui/*`

- **`plugins/entity/*`** — 49 типов сущностей графа (ADR, diagram, component, task, document, requirement, rule, use-case, milestone, glossary-term, символы кода и др.) как отдельные плагины. Каждый тип регистрирует свой `OperationProvider` с операциями `*.create/upsert/update/get/list/search/relation.*` и объявляет правила связей. Сущности — это факты графа, а не таблицы СУБД.
- **`plugins/view/*`** — страницы и UI-модули поверх UI Kit: `catalog`, `collection`, `object-page`, `home`, `glossary`, `relations`, `settings`, `logs`, `tracker`, `automations`, `onboarding`, `sources`. Плагин `view/settings` в `ALX-5284` получит управление токенами и заявками через публичные компоненты.
- **`plugins/ui/*`** — базовые компоненты UI Kit (кнопки, поля, таблицы, карточки, хлебные крошки, evidence-panel, provenance-badge, diagram-frame и др.); прикладные экраны не дублируют их.
- **`plugins/renderer/*`** — рендереры диаграмм `mermaid`, `likec4`, `archify`; **`plugins/nav/sidebar`** — навигация; **`plugins/preset/*`** — декларативные пресеты `product-management` и `dev-workspace`.

## 4. Три разных вида состояния

1. **Граф (пользовательские знания).** Сущности и связи в виде justifications: `madarch_graph_justifications` (факты с временем действия/отзыва), `madarch_graph_receipts` (идемпотентность записи), `madarch_graph_revisions` (ревизия для курсоров и инвалидации). Владелец — `plugins/storage/graph`, доступ — через контракт `@madarch/contract-graph` и операции `graph.*`. Документы, ADR, компоненты, задачи и схемы — это сущности графа.
2. **Системные таблицы PostgreSQL (оперативное состояние).** Не знания, а служебное состояние: `auth_*` (сессии, коды, токены, pairing, OAuth) — `plugins/storage/auth`; `ai_workspace_policies`, `ai_budget_reservations` — `plugins/storage/ai`; `automation_rules/runs/progress` — `plugins/storage/automation`; `madarch_migrations/outbox/events` и пул — `plugins/storage/postgres`; квитанции операций — через `plugins/storage/operation-receipts` в `madarch_events`; очереди pg-boss — `plugins/queue/pg-boss`. Каждый домен имеет одного владельца SQL и миграций; чужой код не обращается к таблицам напрямую.
3. **Настройки (не таблицы).** Конфигурация сервера и пространств: файл `MADARCH_HOME/workspaces.json` и `marketplace-sources.json` (`apps/madarch/src/start-flow.ts`), переменные окружения (`MADARCH_PG_URL`, `MADARCH_GRAPH`, `MADARCH_TEMPLATE`, `MADARCH_SEED`, `MADARCH_AI_PROFILES`, `MADARCH_FILL_*`, `MADARCH_WEB_PORT/HOST/ORIGIN`, `MADARCH_HOST_ACCESS`, `MADARCH_WEBHOOKS`, `MADARCH_TELEMETRY_FILE`, `MADARCH_LOCALE_OVERLAY`, `MADARCH_NO_OPEN`), а также статические capability grants в `apps/madarch/src/host.ts` (`HostAccess`, `PLATFORM_PERMISSIONS`, `LOCAL_PERMISSIONS`, `parseAccess`) и разрешения ядра `packages/kernel/src/capabilities.ts`. Настройки не являются сущностями графа; изменение конфигурации не создаёт фактов знаний.

## 5. Точка композиции и поток вызова

`apps/madarch/src/main.ts` создаёт `Host` и ядро, `start-flow.ts` собирает marketplace/workspace/базовые плагины, `graph-wiring.ts` подключает `postgres`/`graph`/`graph-operations`/сущности/`fill`, `host.ts` хранит текущий доступ браузера/CLI (`principal`, `workspaceId`, `revision`, `permissions`, `opaque`) и ограничивает права. Вызов из браузера, CLI или MCP попадает в `Operations.invoke`, который проверяет право на операцию и передаёт управление обработчику плагина; обработчик работает через контрактные сервисы, не зная, откуда пришёл запрос. В `ALX-5284` сюда добавляется `auth.authenticate` и сужение прав до пересечения прав субъекта и делегации на каждом запросе.

## Опорные файлы

- Ядро: [`packages/kernel/src/composition.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/kernel/src/composition.ts), [`capabilities.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/kernel/src/capabilities.ts), [`tracing.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/kernel/src/tracing.ts).
- SDK: [`packages/plugin-api/src/index.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/plugin-api/src/index.ts).
- Контракты: [`contracts/storage`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/contracts/storage/src/index.ts), [`contracts/graph`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/contracts/graph/src/index.ts), [`contracts/operations`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/contracts/operations/src/index.ts), [`contracts/ai`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/contracts/ai/src/index.ts), [`contracts/ui`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/packages/contracts/ui/src/index.ts).
- Хранилище и граф: [`storage/postgres/src/index.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/storage/postgres/src/index.ts), [`storage/graph/src/statements.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/storage/graph/src/statements.ts), [`storage/ai/src/statements.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/storage/ai/src/statements.ts), [`storage/automation/src/statements.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/storage/automation/src/statements.ts), [`data/graph-operations/src/index.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/data/graph-operations/src/index.ts).
- Композиция и настройки: [`apps/madarch/src/host.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/apps/madarch/src/host.ts), [`graph-wiring.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/apps/madarch/src/graph-wiring.ts), [`start-flow.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/apps/madarch/src/start-flow.ts).
- AI: [`plugins/ai/acp/src/index.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/ai/acp/src/index.ts), [`apps/madarch/src/ai.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/apps/madarch/src/ai.ts).
- Интерфейсы: [`plugins/interface/cli/src/index.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/interface/cli/src/index.ts), [`plugins/interface/mcp/src/index.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/interface/mcp/src/index.ts), [`plugins/platform/operations/src/index.ts`](https://github.com/shady2k/madarch/blob/6e42c17a49cfcd5672a07f84efe921750e16e406/plugins/platform/operations/src/index.ts).
- Связанные решения и задачи: ADR-0008 (авторизация CLI и MCP), ADR-0009 (доверие и валидация контрактов), `ALX-5284`, `ALX-5285`, `ALX-5303`, эпик `ALX-4682`. Документ и задачи `ALX-5284`, `ALX-5285`, `ALX-5303` привязаны к вехе Dogfooding `milestone-5fccc9bbd18e083dcadce0f17cd90263230c275b621464064f7e4cf121fea604`; эпик `ALX-4682` в неё не входит.
