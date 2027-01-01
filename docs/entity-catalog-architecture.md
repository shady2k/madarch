# Архитектура каталога сущностей `madarch` v2 (DAG, декларативные пресеты и волны)

> Статус: **утверждённая спецификация v2** (27.12.2026, с учётом ревью Архитектора)\
> Контекст: пересмотр 54 текущих сущностей `v2` (`5 служебных + 49 прикладных`) и 509 типов `legacy/v1` (`d5ee731e7`) для:
>
> 1. Запуска живого сквозного маршрута dogfooding на `:7823`: `product -> goal -> feature -> use-case / screen (Doop) -> task / PR -> file / test -> deployment`.
> 2. Перехода на модульные декларативные пакеты (пресеты) поверх плагина графа в Cordis: система управления продуктом, трекер, база знаний / второй мозг / заметочник, память агентов, CRM и headless CMS.

---

## 1. Базовые принципы и обязательные ограничения (P1)

1. **Платформа на Cordis, граф как плагин:** микроядро не знает о графе и доменах. Прикладные сущности живут как независимые плагины.
2. **Критерий «атрибут vs сущность»:** выносить понятие в отдельный плагин только при выполнении **минимум 2 из 3 признаков**: переиспользование (многие-ко-многим), собственный жизненный цикл/проверка, самостоятельная навигация.
   - `preconditions` остаётся текстовым атрибутом `use-case`; переиспользуемые предусловия выражаются связями (`dependsOn -> use-case`, `requiresState -> state`, `requiresRule -> rule`).
3. **Единый контракт чтения без миграции ключей (`ALX-5562`):**
   - `shortId` (**Код** / _Code_, nullable, только при явном префиксе), `title` (**Название** / _Title_, из `titleField` без дубля алиаса в «Столбцы»), `summary` (**Краткое описание** / _Summary_, до 2 строк), `id` (**ID записи** / _Record ID_, скрыт по умолчанию);
   - Метаданные: `entityType`, `createdAt`, `updatedAt`, `createdBy` (новое nullable), `updatedBy`, `version`, `provenance`, `evidence`.
4. **5 служебных типов платформы (`block`, `data-collection`, `data-query`, `saved-view`, `statement`):**
   - **НЕ отключать как плагины** (на них завязаны страницы, представления и `source-excerpt`).
   - Скрывать из прикладного каталога **метаданными видимости**, сохраняя CRUD, операции, права, существующие ID и рёбра.
   - `statement` остаётся самостоятельным проверяемым утверждением с автором, источником, свежестью и принятием (не смешивать с `memory`).
5. **Декларативные пресеты (Срез 0, обязательное условие до расширения пакетов):**
   - Убрать хардкод 2 шаблонов и безусловное подключение кодовых плагинов из `apps/madarch/src/` (`entities.ts`, `host.ts`, `web-plugins.ts`, `start-flow.ts`, `graph-wiring.ts`).
   - Ввести единый декларативный рецепт состава из манифестов (обязательные зависимости и явные опциональные контракты) и общий разрешитель состава/прав/вкладов для `host + web`.
   - Отключение пакета скрывает его операции и UI-вклады, но **не удаляет данные и ID**.
   - Foundation — библиотека переиспользуемых возможностей, а не обязательный монолит.
   - **Критерий приёмки Среза 0:** чистый запуск (а) пустого workspace, (б) `product + tracker`, (в) второго пресета без разработки (нет лишних прав/операций, одиночный запуск плагинов, повторное включение без потери ID и представлений).

---

## 2. Две раздельные схемы: строгий DAG владения vs трассировка

### 2A. Строгий DAG владения (`child -> owner`, без циклов)

Определяет обязательного предка при создании записи, топологический порядок `fill` и запрет циклов в `gates/`:

```mermaid
flowchart TD
  %% Корневые типы (root)
  product["product (root)"]
  sys["software-system (root)"]
  repo["repository (root)"]
  env["environment (root)"]
  rule["rule (root)"]
  rs["runtime-scenario (root)"]
  sm["state-machine (root)"]
  db["database (root вручную; fill -> repository)"]

  %% Обязательные зависимости владения (child -> owner)
  uc["use-case"] -->|doc.use-case-system REQ| sys
  dir["directory"] -->|code.directory-repository REQ| repo
  file["file"] -->|code.file-repository REQ| repo
  sym["symbol"] -->|code.symbol-file REQ| file
  tc["test-case"] -->|code.test-case-file REQ| file
  tr["test-result"] -->|test-result-test REQ| tc
  pr["pull-request (+)"] -->|pr-repository REQ| repo
  commit["commit"] -->|commit-repository REQ| repo
  contract["contract"] -->|code.contract-repository REQ| repo
  apiop["api-operation"] -->|code.operation-contract REQ| contract
  ciw["ci-workflow"] -->|code.ci-workflow-repository REQ| repo
  cij["ci-job"] -->|code.ci-job-workflow REQ| ciw
  tbl["table"] -->|code.table-database REQ| db
  dep["deployment"] -->|deployedTo REQ| env
  rc["rule-check"] -->|rule-check-rule REQ| rule
  step["scenario-step"] -->|scenario-step-scenario REQ| rs
  st["state"] -->|state-belongs-to-machine REQ| sm
  trans["transition"] -->|transition-machine REQ| sm
```

_Уточнения DAG:_

- `use-case -> software-system`, `directory -> repository`, `deployment -> environment` — обязательны при создании во всех каналах (`ALX-5563`).
- `database -> repository` — опционально вручную, обязательно для `fill`.
- `acceptance-criterion` имеет ровно одно обязательное ребро `verifies` к **одному** из разрешённых типов (`requirement` | `use-case` | др., не к `test-case`).
- Иерархии одного типа (`goal -> goal`) требуют проверки циклов на уровне записей, только если объявлены как иерархия.

### 2B. Сквозная трассировка (не DAG, инверсы выводятся из одного ребра)

Показывает однонаправленные смысловые связи от продукта и макета Doop до кода и стенда:

```mermaid
flowchart LR
  product["product (+)"] -->|hasGoal| goal["goal (+)"]
  product -->|hasSystem| sys["software-system"]
  feature["feature (+)"] -->|delivers| goal
  feature -->|inMilestone| ms["milestone"]
  uc["use-case"] -->|partOf| feature
  uc -->|forPersona| persona["persona (+)"]
  screen["screen (+ Doop link)"] -->|supports| uc
  screen -->|usesComponent| uic["ui-component (+)"]
  req["requirement"] -->|partOf| feature
  ac["acceptance-criterion"] -->|verifies 1-of| uc
  task["task"] -->|partOf| feature
  pr["pull-request (+)"] -->|implements| task
  rf["review-finding (+)"] -->|targets| pr
  rs["runtime-scenario / code"] -->|realises| uc
  tc["test-case"] -->|checks| ac
  rel["release"] -->|fromRepo| repo["repository"]
  dep["deployment"] -->|deploysRelease| rel
  inc["incident"] -->|affects| env["environment"]
```

---

## 3. Инвентаризация текущих 54 сущностей (`5 служебных + 49 прикладных`)

- **Служебные (5, скрыть из прикладного каталога метаданными видимости):** `block`, `data-collection`, `data-query`, `saved-view`, `statement`.
- **Общие кирпичики — уже есть (6):** `person`, `account`, `document`, `task`, `glossary-term`, `open-question`.
- **Пакет «Продукт и разработка» — уже есть (43):**
  - _Требования и контекст (6):_ `use-case`, `requirement`, `acceptance-criterion`, `domain`, `bounded-context`, `known-issue`.
  - _Архитектура (15):_ `software-system`, `external-system`, `adr`, `rule`, `rule-check`, `crosscutting-concept`, `component`, `diagram`, `technology`, `runtime-scenario`, `scenario-step`, `state-machine`, `state`, `transition`, `state-event`.
  - _Работа (2):_ `milestone`, `defect`.
  - _Код, БД и тесты (15):_ `repository`, `directory`, `file`, `symbol`, `commit`, `module`, `service`, `contract`, `api-operation`, `database`, `table`, `ci-workflow`, `ci-job`, `test-case`, `test-result`.
  - _Поставка и эксплуатация (5):_ `release`, `deployment`, `environment`, `host`, `incident`.

---

## 4. Волна 1 (20 новых лёгких плагинов в 3 срезах, без будущих миграций)

Реализуется сразу после `ALX-5562` и **Среза 0** (декларативные пресеты). Все типы создаются сразу отдельными плагинами `plugins/entity/*`, чтобы не конвертировать записи позже:

### Срез 1А — «Верх продукта, люди и заметки» (8 типов)

| Сущность       | RU / EN                    |  Код   | DAG    | Назначение                                                                             |
| :------------- | :------------------------- | :----: | :----- | :------------------------------------------------------------------------------------- |
| `product`      | Продукт / Product          | `PROD` | `root` | Долгоживущая продуктовая ценность (верхний паспорт проекта)                            |
| `goal`         | Цель / Goal                | `GOAL` | `root` | Измеримый результат (отдельно от `milestone` как контрольной даты/среза)               |
| `persona`      | Персона / Persona          |   —    | `root` | Роль / тип пользователя (вместо текстовой строки в `use-case`)                         |
| `feature`      | Фича / Feature             | `FEAT` | `root` | Поставляемая возможность (отдельно от `requirement` как проверяемого ограничения)      |
| `organization` | Организация / Organization |   —    | `root` | Компания / клиент / подразделение (фундамент для продукта и CRM)                       |
| `team`         | Команда / Team             |   —    | `root` | Команда людей/агентов, владеющая продуктом или сервисом                                |
| `role`         | Роль / Role                |   —    | `root` | Организационная или системная роль                                                     |
| `note`         | Заметка / Note             |   —    | `root` | Лёгкая быстрая заметка (основа второго мозга и быстрых записей без тяжести `document`) |

### Срез 1Б — «Дизайн (Doop) и PR/Ревью» (5 типов)

| Сущность         | RU / EN                          |  Код  | DAG          | Назначение                                                                                |
| :--------------- | :------------------------------- | :---: | :----------- | :---------------------------------------------------------------------------------------- |
| `screen`         | Экран / Screen                   | `SCR` | `root`       | Продуктовый экран, связанный с `use-case` и `ui-component`                                |
| `design-frame`   | Макет / Design frame             |   —   | `screen`     | Конкретный фрейм Doop (canvas/frame ID, брейкпоинт `1440×900` / `390×844`, статус сверки) |
| `ui-component`   | UI-компонент / UI component      |   —   | `root`       | Компонент UI Kit (связь с кодом `file`/`module` и `screen`/`design-frame`)                |
| `pull-request`   | Pull Request / Pull request      | `PR`  | `repository` | PR в репозитории, связывает `task`, `commit` и `review-finding`                           |
| `review-finding` | Замечание ревью / Review finding |   —   | `root`       | Находка ревью кода или визуальной сверки с Doop                                           |

### Срез 1В — «Требования, R&D и практики агентов» (7 типов)

| Сущность         | RU / EN                               |  Код   | DAG    | Назначение                                                                         |
| :--------------- | :------------------------------------ | :----: | :----- | :--------------------------------------------------------------------------------- |
| `user-story`     | Пользовательская история / User story |  `US`  | `root` | Пользовательская история (уточняется `use-case`/`requirement`, входит в `feature`) |
| `hypothesis`     | Гипотеза / Hypothesis                 | `HYP`  | `root` | Продуктовая гипотеза и критерий проверки                                           |
| `risk`           | Риск / Risk                           | `RISK` | `root` | Риск продукта/архитектуры/вехи и меры снижения                                     |
| `technical-debt` | Техдолг / Technical debt              | `DEBT` | `root` | Зафиксированный технический долг со связью на код и задачу                         |
| `practice`       | Практика / Practice                   | `PRAC` | `root` | Рабочая практика команды/агентов (может закрепляться через `rule`/`rule-check`)    |
| `skill`          | Навык / Skill                         |   —    | `root` | Переиспользуемый навык агента (ссылка на источник/версию)                          |
| `handoff`        | Передача работы / Handoff             |   —    | `root` | Зафиксированная передача контекста между сессиями/агентами                         |

---

## 5. Сохранённый список на будущее (Волна 2 и Волна 3)

### 5.1. Волна 2 — Универсальные пакеты (пресеты поверх общих кирпичиков)

| Пакет (пресет)                             | Переиспользуемые кирпичики                                                           | Новые сущности пакета                                                                                     |
| :----------------------------------------- | :----------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| **Второй мозг / база знаний / заметочник** | `note`, `document`, `person`, `task`, `glossary-term`, `open-question`               | `topic`, `source` (книга/статья/видео/URL), `idea`, `project`                                             |
| **Память для агентов**                     | `person`, `account`, `note`, `open-question`, `task`, `practice`, `skill`, `handoff` | `memory` _(строго с областью доступа, отзывом и сроком жизни; не смешивать со `statement`)_, `preference` |
| **Трекер задач**                           | `task`, `person`, `team`, `note`, `document`                                         | `project`, `milestone`, `feature`, `defect`                                                               |
| **CRM**                                    | `person`, `organization`, `note`, `document`, `task`                                 | `deal`, `interaction` (звонок/письмо/встреча), `offer`                                                    |
| **Headless CMS**                           | `document`, `note`, `person`, `topic`                                                | `content-entry`, `channel`, `asset` _(из `v1/design`)_                                                    |

### 5.2. Волна 3 — Архивные энтерпрайз-пакеты из `legacy/v1` (509 типов, подключаются по спросу)

- **Security & AppSec** (47): `threat`, `vulnerability`, `sbom`, `sast-scan`, `iam-*`, `secret`...
- **Infrastructure & Kubernetes / IaC** (35): `k8s-*`, `terraform-*`, `dns-record`, `firewall-rule`...
- **QA Lab & Performance** (33): `load-test`, `chaos-experiment`, `flaky-test`, `mutant`...
- **Privacy & Compliance** (16): `consent`, `processing-activity`, `personal-data-category`...
- **Resilience & DR** (16): `backup`, `failover`, `disaster-recovery-plan`, `drill`...
- **Observability & SRE** (часть `operations`): `slo`, `sli`, `alert-rule`, `postmortem`, `on-call-schedule`...
- **ML / AI Governance** (10), **FinOps / Costs** (9), **Suppliers** (6), **Decommissioning** (4).

## Internal catalog types

The source ID `madarch.internal.entity-catalog` identifies this decision, dated
2026-12-28. It defines the local catalog types `note`, `open-question`, `idea`
and `research`, as well as `block`, `data-collection`, `data-query`,
`saved-view`, `handoff`, `rule-check`, `account`, `adr`, `diagram`, `glossary-term`
and `rule`. Each plugin declares that ID in the top-level `sources` array
of its schema. The schema operation resolves IDs to the corresponding
`catalogSources` records, with the publisher, document, version, section, URL
and attribution kind.

The top-level declaration describes the type. The `fields.sources` property
describes evidence supplied for an individual idea or research record.

During migration the DAG gate requires a source declaration for migrated types whenever they are installed in the repository. It checks all
supplied source IDs for membership and duplicates without accessing the network.
