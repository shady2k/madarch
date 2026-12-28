#!/usr/bin/env python3
"""Publish architecture map and ADRs for ALX-5286 to the live kernel-v2 wiki (:7823).

Idempotent: entities are resolved/updated before creating links; request ids are
deterministic. Content lives in markdown/mermaid files next to this script.
"""
import json
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STAND_URL = "http://192.168.0.25:7823"
SERVICE_ID = "service-fc1436431d1426ef647c24ea62834cb364cb3079fb4a918d8306c7de30164eee"
MILESTONE_ID = "milestone-5fccc9bbd18e083dcadce0f17cd90263230c275b621464064f7e4cf121fea604"
COMMIT = "4d4ef900772e37ed6b695078aab46284836705f0"
COMMIT_SHORT = "4d4ef9007"
NS = uuid.UUID("6f3a0f1e-8f2d-5b7a-9c4e-528600000000")


def req_id(key: str) -> str:
    return str(uuid.uuid5(NS, key))


def invoke(op: str, payload: dict) -> dict:
    body = json.dumps(payload, ensure_ascii=False)
    proc = subprocess.run(
        [
            "curl",
            "-sS",
            "-m",
            "30",
            "-X",
            "POST",
            f"{STAND_URL}/api/operations/invoke?name={op}",
            "-H",
            "x-madarch-request: invoke",
            "-H",
            "content-type: application/json",
            "-H",
            "host: 192.168.0.25:7823",
            "--data-binary",
            "@-",
        ],
        input=body,
        text=True,
        capture_output=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"{op}: curl failed: {proc.stderr.strip()}")
    try:
        out = json.loads(proc.stdout)
    except Exception as exc:
        raise RuntimeError(f"{op}: non-JSON response: {proc.stdout[:500]}") from exc
    if isinstance(out, dict) and "error" in out:
        raise RuntimeError(f"{op}: {out['error']}")
    return out


def value_of(out: dict):
    return out.get("value")


def markdown(name: str) -> str:
    return (ROOT / name).read_text(encoding="utf-8").strip() + "\n"


# ---------------------------------------------------------------- components
NEW_COMPONENTS = [
    dict(
        name="packages/plugin-api",
        title="packages/plugin-api — SDK плагинов (Plugin, PluginContext, ServiceToken)",
        componentKind="contract",
        status="active",
        description="Публичный SDK авторов плагинов: Plugin, PluginManifest, PluginContext, ServiceToken<T>, Disposable, Migration, ExtensionPoint. Не зависит от предметных контрактов.",
        contracts=["@madarch/plugin-api"],
    ),
    dict(
        name="packages/contracts/storage",
        title="packages/contracts/storage — Контракт Storage, outbox и eventLog",
        componentKind="contract",
        status="active",
        description="DI-токен storage (@madarch/contract-storage, v1.0.0): transaction с исходом committed/rolled_back/unknown и символом-хэндлом транзакции, tx.query только параметризованно, outbox, eventLog, migrate. Единственный контракт доступа к PostgreSQL.",
        contracts=["@madarch/contract-storage"],
    ),
    dict(
        name="packages/contracts/graph",
        title="packages/contracts/graph — Контракт Graph и GraphStorage",
        componentKind="contract",
        status="active",
        description="DI-токены graph и graph.storage (@madarch/contract-graph): Scope {graphId, subject, revision}, Justification, Query, страницы, Graph.apply/read и GraphStorage для обоснований графа.",
        contracts=["@madarch/contract-graph"],
    ),
    dict(
        name="packages/contracts/operations",
        title="packages/contracts/operations — Контракт операций и прав",
        componentKind="contract",
        status="active",
        description="@madarch/contract-operations: Operations, operations.scoped/registry, OperationSpec (permission, mode read/write, inputSchema), OperationContext (principal, workspaceId, revision, signal), RunPrincipal, RuleAuthority.",
        contracts=["@madarch/contract-operations"],
    ),
    dict(
        name="packages/contracts/auth",
        title="packages/contracts/auth — Контракт Auth/AuthStore и токены auth/auth.store",
        componentKind="contract",
        status="active",
        description="@madarch/contract-auth (v1.0.0): экспортирует Auth (authenticate, createLoginCode, openLocalSession, login, logout, issueToken, listTokens, revokeToken, createPairing, approvePairing, rejectPairing, claimPairing), AuthStore (createLoginCode, createSession, consumeLoginCode, revokeSession, findSession, findToken, issueToken, listTokens, revokeToken, createPairing, approvePairing, rejectPairing, claimPairing), токены auth = { name: \"auth\", version: \"1.0.0\" } и authStore = { name: \"auth.store\", version: \"1.0.0\" }, типы AuthAction (read/create/update/delete), AuthGrant, Delegation; без SQL/storage/pg. Лимит пакета 70 строк. Активен на срезе 4d4ef9007.",
        contracts=["@madarch/contract-auth"],
    ),
    dict(
        name="packages/contracts/mcp",
        title="packages/contracts/mcp — Контракт MCP Streamable HTTP (план ALX-5285)",
        componentKind="contract",
        status="planned",
        description="Целевой @madarch/contract-mcp (план ALX-5285): mcp.http.handle(request, scopedOps) для Streamable HTTP /mcp поверх общей проверки auth.authenticate и Operations.forClient. На срезе 4d4ef9007 отсутствует.",
        contracts=["@madarch/contract-mcp"],
    ),
    dict(
        name="packages/contracts/ai",
        title="packages/contracts/ai — Контракт AI-провайдеров и бюджетов",
        componentKind="contract",
        status="active",
        description="@madarch/contract-ai: ai.store (AiStore — политики пространств, резервы и расчёт бюджетов), ai.for(id) (Ai — открытие сессий), ai.provider(id) (AiProvider), AiPolicy, AiBudget, AiUsage, RunPrincipal.",
        contracts=["@madarch/contract-ai"],
    ),
    dict(
        name="packages/contracts/ui",
        title="packages/contracts/ui — Контракт UI Kit и страниц",
        componentKind="contract",
        status="active",
        description="@madarch/contract-ui: uiPlugin, токены UI-модулей, страницы, узлы, публичные компоненты, cn, readProvenance/provenanceProps, тема. Прикладные экраны собираются только из UI Kit.",
        contracts=["@madarch/contract-ui"],
    ),
    dict(
        name="plugins/storage/graph",
        title="plugins/storage/graph — Хранилище графа PostgreSQL",
        componentKind="plugin",
        status="active",
        description="GraphStorage поверх PostgreSQL (миграции graph.v1.schema.1 и следующие): madarch_graph_justifications, madarch_graph_receipts, madarch_graph_revisions. Требует storage (и queue для событий автоматизаций), публикует graph.storage. Без TypeGraph (ADR-0007).",
        contracts=["@madarch/contract-graph", "@madarch/contract-storage"],
    ),
    dict(
        name="plugins/storage/ai",
        title="plugins/storage/ai — Хранилище AI-политик и бюджетов",
        componentKind="plugin",
        status="active",
        description="Единственный владелец таблиц ai_workspace_policies и ai_budget_reservations (миграция ai_storage_v1), публикует ai.store; SQL только через storage и параметризованный tx.query.",
        contracts=["@madarch/contract-ai", "@madarch/contract-storage"],
    ),
    dict(
        name="plugins/storage/automation",
        title="plugins/storage/automation — Хранилище автоматизаций",
        componentKind="plugin",
        status="active",
        description="Единственный владелец таблиц automation_rules, automation_runs, automation_progress (миграция automation_storage_v1), публикует automation.storage; SQL только через storage.",
        contracts=["@madarch/contract-automation", "@madarch/contract-storage"],
    ),
    dict(
        name="plugins/storage/auth",
        title="plugins/storage/auth — Хранилище auth_* (auth.storage.001)",
        componentKind="plugin",
        status="active",
        description="@madarch/plugin-auth-storage (madarch.id auth-storage-postgres): единственный владелец таблиц auth_* и параметризованного SQL в statements.ts; миграция auth.storage.001 (auth_principals, auth_login_codes, auth_browser_sessions, auth_delegated_tokens, auth_pairing_requests). Требует storage, публикует auth.store (authStore); подключён в apps/madarch/src/main.ts и gates/storage-owners.json. auth.storage.002 (OAuth-таблицы) — план ALX-5285. В БД только хэши секретов. Активен на срезе 4d4ef9007.",
        contracts=["@madarch/contract-auth", "@madarch/contract-storage"],
    ),
    dict(
        name="plugins/storage/operation-receipts",
        title="plugins/storage/operation-receipts — Квитанции операций",
        componentKind="plugin",
        status="active",
        description="Преобразует квитанцию операции в событие operation.receipt и добавляет через eventLog в madarch_events; собственных таблиц не имеет.",
        contracts=["@madarch/contract-operation-receipt", "@madarch/contract-event-log"],
    ),
    dict(
        name="plugins/queue/pg-boss",
        title="plugins/queue/pg-boss — Очередь и задания на PostgreSQL",
        componentKind="plugin",
        status="active",
        description="Очередь и задания pg-boss на общем PostgreSQL-пуле: реализует @madarch/contract-queue; отдельного пула и брокера нет.",
        contracts=["@madarch/contract-queue", "@madarch/contract-storage"],
    ),
    dict(
        name="plugins/data/graph-operations",
        title="plugins/data/graph-operations — Операции графа graph.*",
        componentKind="plugin",
        status="active",
        description="Прогрессивные операции graph.read/counts/apply/schema/search/show/text и регистрация событий-операций; поиск/просмотр/текст — через @madarch/graph-query. В ALX-5284 права фильтруют данные до snapshotOf, поиска, подсчёта и пагинации.",
        contracts=["@madarch/contract-graph", "@madarch/contract-operations"],
    ),
    dict(
        name="plugins/auth/local",
        title="plugins/auth/local — Локальные правила авторизации и операции auth.*",
        componentKind="plugin",
        status="active",
        description="@madarch/plugin-auth-local (madarch.id auth-local): экспортирует createLocalAuth и authOperations (operations.provider.auth). Требует authStore (НЕ storage), публикует auth и операции auth.tokens.issue/list/revoke, auth.pairing.approve/reject (permission auth.manage, только прямой доступ без runPrincipal). Подключён в apps/madarch/src/main.ts (grant auth-local читает auth.store, предоставляет auth и operations.provider.auth), описан в gates/auth-policy.ts; лимит пакета 209 строк. Импорт @madarch/contract-storage, разрешения storage/pg, SQL и statements.ts запрещены. Активен на срезе 4d4ef9007.",
        contracts=["@madarch/contract-auth", "@madarch/contract-operations"],
    ),
    dict(
        name="plugins/platform/events",
        title="plugins/platform/events — Платформенные события",
        componentKind="plugin",
        status="active",
        description="Публикует сервис events (platformEvents) поверх queue: подписки, emit и stage доставок.",
        contracts=["@madarch/contract-queue"],
    ),
    dict(
        name="plugins/platform/automation",
        title="plugins/platform/automation — Исполнение автоматизаций",
        componentKind="plugin",
        status="active",
        description="Исполнение правил автоматизации: читает automationStore, ставит задания в очередь и запускает операции через scopedOperations; пишет прогресс и квитанции.",
        contracts=["@madarch/contract-automation", "@madarch/contract-operations", "@madarch/contract-queue"],
    ),
    dict(
        name="plugins/platform/fill",
        title="plugins/platform/fill — Планирование и заполнение",
        componentKind="plugin",
        status="active",
        description="Планирование и выполнение заполнения (fill.plan/run): детерминированные производители и агент с ограниченным набором graph.read/search; не имеет прямого доступа к SQL.",
        contracts=["@madarch/contract-fill", "@madarch/contract-operations", "@madarch/contract-ai"],
    ),
    dict(
        name="plugins/platform/ai",
        title="plugins/platform/ai — Платформенный слой AI",
        componentKind="plugin",
        status="active",
        description="Платформенный слой AI: открытие сессий провайдеров, бюджеты и резервы, отмена и права запуска через @madarch/contract-ai и ai.store. Драйвер провайдера ai.provider(\"acp\") поставляет plugins/ai/acp через тот же контракт.",
        contracts=["@madarch/contract-ai"],
    ),
    dict(
        name="plugins/platform/translation",
        title="plugins/platform/translation — Перевод графа и UI",
        componentKind="plugin",
        status="active",
        description="Перевод полей графа и каталогов UI с глоссарием и проверкой плейсхолдеров; использует @madarch/contract-ai.",
        contracts=["@madarch/contract-ai"],
    ),
    dict(
        name="plugins/platform/contract-validator",
        title="plugins/platform/contract-validator — Валидация контрактов (план ALX-5303)",
        componentKind="plugin",
        status="planned",
        description="Целевой системный плагин строгой декларативной валидации вызовов контрактов в режимах strict (dev/CI — все вызовы) и boundary (прод — внешняя граница и неподписанные плагины). Ядро даёт interceptor и fail-closed; модель доверия — ADR-0009 (ALX-5303). На срезе 4d4ef9007 отсутствует.",
        contracts=["@madarch/contract-operations"],
    ),
    dict(
        name="plugins/interface/cli",
        title="plugins/interface/cli — CLI на commander",
        componentKind="plugin",
        status="active",
        description="CLI на commander: status/list/describe/invoke/connect/mcp (stdio)/agent-guide и команды чтения графа; в ALX-5284 добавит login и импорт Bearer-токена из stdin.",
        contracts=["@madarch/contract-operations"],
    ),
    dict(
        name="plugins/interface/mcp",
        title="plugins/interface/mcp — MCP stdio и Streamable HTTP (план ALX-5285)",
        componentKind="plugin",
        status="active",
        description="MCP stdio-сервер (JSON-RPC tools/list, tools/call). В ALX-5285 получит Streamable HTTP /mcp и OAuth 2.1 поверх @madarch/contract-mcp и auth; stdio сохраняется.",
        contracts=["@madarch/contract-operations", "@madarch/contract-mcp"],
    ),
    dict(
        name="plugins/interface/webhooks",
        title="plugins/interface/webhooks — Входящие webhooks",
        componentKind="plugin",
        status="active",
        description="Приём и обработка входящих webhooks через единый network-шлюз.",
        contracts=["@madarch/contract-network"],
    ),
    dict(
        name="plugins/view/settings",
        title="plugins/view/settings — Настройки пространства",
        componentKind="plugin",
        status="active",
        description="Настройки пространства и (в ALX-5284) управление токенами/заявками только через публичные компоненты UI Kit и штатные /api/operations + /api/operations/invoke.",
        contracts=["@madarch/contract-ui", "@madarch/contract-operations"],
    ),
    dict(
        name="plugins/entity/*",
        title="plugins/entity/* — 49 типов сущностей графа как плагины",
        componentKind="plugin",
        status="active",
        description="Каждый тип сущности графа (adr, diagram, component, task, document, requirement, rule, use-case, milestone, glossary-term, symbol и др.) — отдельный плагин с OperationProvider, правилами связей и операциями create/upsert/get/list/search/relation.*.",
        contracts=["@madarch/contract-graph", "@madarch/contract-operations"],
    ),
    dict(
        name="plugins/ui/*",
        title="plugins/ui/* — Базовые компоненты UI Kit",
        componentKind="plugin",
        status="active",
        description="Базовые компоненты UI Kit (кнопки, поля, таблицы, карточки, хлебные крошки, dialog, evidence-panel, provenance-badge, diagram-frame и др.); прикладные экраны не дублируют их.",
        contracts=["@madarch/contract-ui"],
    ),
    dict(
        name="plugins/renderer/*",
        title="plugins/renderer/* — Рендереры диаграмм",
        componentKind="plugin",
        status="active",
        description="Рендереры диаграмм mermaid, likec4 и archify через @madarch/contract-renderer.",
        contracts=["@madarch/contract-renderer"],
    ),
    dict(
        name="plugins/preset/*",
        title="plugins/preset/* — Пресеты product-management и dev-workspace",
        componentKind="plugin",
        status="active",
        description="Декларативные наборы плагинов/сущностей: product-management и dev-workspace.",
    ),
    dict(
        name="packages/operation-scope",
        title="packages/operation-scope — Проверка области прав и делегирования",
        componentKind="plugin",
        status="active",
        description="Проверка области прав: clientHost/clientOperation, пересечение прав субъекта и делегации, редактирование безопасных аргументов (safeArgs). В ALX-5284 закрывает наследование прав хоста.",
        contracts=["@madarch/contract-operations"],
    ),
    dict(
        name="packages/operation-spec",
        title="packages/operation-spec — Строгие схемы операций",
        componentKind="plugin",
        status="active",
        description="assertBindingId, compileValidator, buildDescriptor: валидация OperationSpec и компиляция строгих схем; в ALX-5303 закрывает parse: x => x и пустые схемы.",
        contracts=["@madarch/contract-operations"],
    ),
    dict(
        name="packages/graph-query",
        title="packages/graph-query — Прогрессивные чтения графа",
        componentKind="plugin",
        status="active",
        description="searchInput, read operations schema/show/text, snapshotOf, withoutEvidence; в ALX-5284 права фильтруют данные до snapshotOf, поиска, подсчётов и пагинации.",
        contracts=["@madarch/contract-graph"],
    ),
    dict(
        name="packages/entity-runtime",
        title="packages/entity-runtime — Рантайм сущностей графа",
        componentKind="plugin",
        status="active",
        description="defineEntity, entityId/keyId/keyRelation, edgeId, safeApply, createRelationOps, parseWrite; на нём построены 49 плагинов plugins/entity/*.",
        contracts=["@madarch/contract-graph", "@madarch/contract-operations"],
    ),
]

EXISTING_UPDATES = {
    "packages/kernel": dict(
        status="active",
        description="Микроядро композиции (срез 4d4ef9007): bootstrap, composition, activation, capabilities, lifecycle, supervisor, health, observability, tracing, effects. Без ajv/TypeBox и new Function; потолок 999 LOC в 10 файлах.",
    ),
    "plugins/interface/web": dict(
        status="active",
        description="HTTP-шлюз и хост браузера (Bun.serve): UI-слоты, локали, /api/operations, /api/operations/invoke, события; в ALX-5284/5285 добавит сессии/CSRF и /mcp.",
    ),
    "plugins/storage/postgres": dict(
        status="active",
        description="Единственный владелец пула pg и контракта storage (срез 4d4ef9007): madarch_migrations, madarch_outbox, madarch_events; остальные плагины работают через storage и не импортируют pg.",
    ),
    "plugins/platform/operations": dict(
        status="active",
        description="Реестр операций и диспетчер Operations: проверка permission/области, квитанции, RunPrincipal; в ALX-5284 передаёт пересечение прав субъекта и делегации.",
    ),
    "plugins/data/graph": dict(
        status="active",
        description="Реализация Graph поверх graph.storage без TypeGraph (ADR-0007): apply/read; срез 4d4ef9007.",
    ),
    "plugins/view/catalog": dict(
        status="active",
        description="Каталог типов и плагинов через UI Kit; срез 4d4ef9007.",
    ),
    "plugins/view/home": dict(
        status="active",
        description="Главная «Карта проекта» через UI Kit и operations; срез 4d4ef9007.",
    ),
    "plugins/view/logs": dict(
        status="active",
        description="События и логи заполнения (view.events) через UI Kit; срез 4d4ef9007.",
    ),
    "plugins/ai/acp": dict(
        status="active",
        description="Драйвер AiProvider плагина plugins/ai/acp (@madarch/plugin-ai-acp, madarch.id ai.acp): профили ACP из MADARCH_AI_PROFILES, запуск процесса, сессия и MCP-мост; публикует ai.provider(\"acp\"). Активен на срезе 4d4ef9007, подключается в apps/madarch/src/ai.ts при заданных профилях.",
    ),
}


def get_entity_or_none(op: str, payload: dict):
    out = invoke(op, payload)
    val = out.get("value")
    if isinstance(val, dict) and "entity" in val:
        return val["entity"]
    return val


def ensure_component(spec: dict, existing_spec: bool) -> tuple[str, str]:
    name = spec["name"]
    got = invoke("component.resolve", {"name": name, "ownerId": SERVICE_ID}).get("value")
    entity = got.get("entity") if isinstance(got, dict) else None
    patch = {k: v for k, v in spec.items() if k in ("title", "status", "description", "contracts")}
    if entity is None:
        data = {
            "requestId": req_id(f"component.create:{name}"),
            "ownerId": SERVICE_ID,
            "name": name,
            **{k: spec[k] for k in ("title", "componentKind", "status", "description") if k in spec},
        }
        if spec.get("contracts") is not None:
            data["contracts"] = spec["contracts"]
        invoke("component.create", data)
        got = invoke("component.resolve", {"name": name, "ownerId": SERVICE_ID}).get("value")
        entity = got.get("entity") if isinstance(got, dict) else None
        if entity is None:
            raise RuntimeError(f"component.create did not persist: {name}")
    else:
        if patch:
            changed = {k: v for k, v in patch.items() if entity.get(k) != v}
            if changed:
                invoke(
                    "component.update",
                    {
                        "requestId": req_id(f"component.update:{name}:{entity.get('version')}"),
                        "id": entity["id"],
                        "expectedVersion": entity.get("version", 1),
                        "patch": changed,
                    },
                )
                got = invoke("component.resolve", {"name": name, "ownerId": SERVICE_ID}).get("value")
                entity = got.get("entity") if isinstance(got, dict) else entity
    return entity["id"], entity["title"]


def main():
    component_ids: dict[str, str] = {}
    for name, spec in EXISTING_UPDATES.items():
        cid, title = ensure_component({"name": name, **spec}, existing_spec=True)
        component_ids[name] = cid
        print(f"component {name} -> {cid} ({title})")

    for spec in NEW_COMPONENTS:
        cid, title = ensure_component(spec, existing_spec=False)
        component_ids[spec["name"]] = cid
        print(f"component {spec['name']} -> {cid} ({title})")

    # ------------------------------------------------------------ diagram
    diagram_id = "dgm-kernel-v2-plugin-boundaries"
    current_diagram = get_entity_or_none("diagram.get", {"id": diagram_id})
    diagram_patch = {
        "title": f"Карта архитектуры kernel-v2: слои, контракты и системные таблицы ({COMMIT_SHORT})",
        "format": "mermaid",
        "content": markdown("diagram.mmd"),
        "description": f"Архитектурная карта `kernel-v2` на ветке `work/kernel-v2-stand`, коммит [`{COMMIT_SHORT}`](https://github.com/shady2k/madarch/commit/{COMMIT}). Пунктир — утверждённые, но ещё не реализованные на этом срезе части (`ALX-5284` — оставшаяся интеграция интерфейсов, `ALX-5285`, `ALX-5303`). Пояснение — в документе «Архитектура kernel-v2» и ADR-0008/ADR-0009.",
        "tags": ["kernel-v2", "architecture", "boundaries", "contracts", f"commit:{COMMIT_SHORT}"],
    }
    if current_diagram is None:
        raise RuntimeError("diagram dgm-kernel-v2-plugin-boundaries not found")
    current_entity = current_diagram.get("entity", current_diagram)
    changed = {k: v for k, v in diagram_patch.items() if current_entity.get(k) != v}
    if changed:
        invoke(
            "diagram.update",
            {
                "requestId": req_id(f"diagram.update:{current_entity.get('version', 'x')}"),
                "id": diagram_id,
                "expectedVersion": current_entity.get("version", 1),
                "patch": changed,
            },
        )
        current_diagram = get_entity_or_none("diagram.get", {"id": diagram_id})
        current_entity = current_diagram.get("entity", current_diagram)
    print(f"diagram {diagram_id} -> updated ({current_entity.get('title')})")

    # ------------------------------------------------------------ document
    doc_identifier = "architecture/kernel-v2"
    doc_title = "Архитектура kernel-v2: микроядро, контракты, плагины и три вида состояния"
    doc_content = markdown("architecture.md")
    got_doc = invoke("document.resolve", {"identifier": doc_identifier}).get("value")
    doc_entity = got_doc.get("entity") if isinstance(got_doc, dict) else None
    if doc_entity is None:
        invoke(
            "document.create",
            {
                "requestId": req_id("document.create:" + doc_identifier),
                "identifier": doc_identifier,
                "kind": "overview",
                "title": doc_title,
                "content": doc_content,
            },
        )
        got = invoke("document.resolve", {"identifier": doc_identifier}).get("value")
        doc_entity = got.get("entity") if isinstance(got, dict) else None
        if doc_entity is None:
            raise RuntimeError("document.create did not persist")
    else:
        patch = {}
        for k, v in (
            ("title", doc_title),
            ("content", doc_content),
            ("kind", "overview"),
        ):
            if doc_entity.get(k) != v:
                patch[k] = v
        if patch:
            invoke(
                "document.update",
                {
                    "requestId": req_id(f"document.update:{doc_identifier}:{doc_entity.get('version')}"),
                    "id": doc_entity["id"],
                    "expectedVersion": doc_entity.get("version", 1),
                    "patch": patch,
                },
            )
            got = invoke("document.resolve", {"identifier": doc_identifier}).get("value")
            doc_entity = got.get("entity") if isinstance(got, dict) else doc_entity
    doc_id = doc_entity["id"]
    print(f"document {doc_identifier} -> {doc_id}")

    # ------------------------------------------------------------ ADRs
    adr_specs = [
        dict(
            id="adr-0008-cli-mcp-authorization",
            identifier="ADR-0008",
            title="Авторизация CLI и MCP: Auth/AuthStore, единый владелец auth_* и закрытие наследования прав хоста",
            summary="Контракт @madarch/contract-auth (Auth/auth, AuthStore/authStore, AuthAction), хранилище plugins/storage/auth как единственный владелец auth_*, правила plugins/auth/local (auth-local) поверх authStore без SQL, закрытие наследования прав хоста и отказ от временной заглушки #889; Streamable HTTP /mcp, OAuth 2.1 и auth.storage.002 — часть ALX-5285.",
            body=markdown("adr-0008.md"),
            tags=["kernel-v2", "auth", "cli", "mcp", "postgres", "security", "ADR-0008"],
            status="accepted",
            context="Временная заглушка #889 хранила сессии CLI/MCP в памяти процесса (Map на 24 часа), использовала HTTP Basic, MADARCH_PAIRING_APPROVAL, Bearer фиксированной длины 72 символа и наследовала права хоста. Это не переживало перезапуск и смешивало субъектов. Владелец 22.12.2026 потребовал переделать авторизацию «как положено»; ALX-5285 добавляет Streamable HTTP /mcp и OAuth 2.1.",
            decision="Разделить ответственность по SRP: @madarch/contract-auth (Auth/auth, AuthStore/authStore, AuthAction/AuthGrant/Delegation без SQL/storage/pg, лимит 70 строк); plugins/storage/auth — единственный владелец таблиц auth_*, миграций auth.storage.001 (реализована) / auth.storage.002 (план ALX-5285) и SQL в statements.ts, требует storage и публикует authStore; plugins/auth/local (auth-local, лимит 209 строк) — реализованные правила входа/выдачи/спаривания/отзыва, требует authStore (НЕ storage), публикует auth и operations.provider.auth (auth.tokens.issue/list/revoke, auth.pairing.approve/reject, permission auth.manage, без runPrincipal), без contract-storage/SQL/statements.ts; подключён в apps/madarch/src/main.ts и gates/auth-policy.ts. apps/madarch только собирает сервисы и grants; без БД защищённый доступ закрыт. На каждый запрос auth.authenticate(credential, audience, signal); Operations.forClient передаёт пересечение прав субъекта и делегации; фильтрация данных графа — до snapshotOf, поиска, подсчёта и пагинации. Удалить заглушки #889 (pairing-store.ts, Basic, MADARCH_PAIRING_APPROVAL, анонимный доступ, Bearer 72, особый approve).",
            consequences="Сессии, коды, делегированные токены, pairing и OAuth-состояния хранятся в PostgreSQL одним владельцем и переживают перезапуск; новые интерфейсы не читают auth_* и не пишут SQL. plugins/auth/local тестируется с тестовым AuthStore без PostgreSQL. Требуется завершить ALX-5284 (интеграция интерфейсов с auth.authenticate и удаление #889) и ALX-5285 (часть 2/2); на срезе 4d4ef9007 уже есть packages/contracts/auth (Auth/AuthStore), plugins/storage/auth (миграция auth.storage.001) и plugins/auth/local, а packages/contracts/mcp, Streamable HTTP /mcp, OAuth 2.1 и auth.storage.002 ещё отсутствуют. Проверки: работа токена после рестарта, отзыв токена/прав, атомарность claim, изоляция ограниченного токена, отсутствие секретов в логах/ответах/квитанциях.",
            date="2026-12-22",
            decision_reason="Владелец 22.12.2026: «Переделывай как положено», правка границы SRP «Исправляй»; временная заглушка #889 отклонена.",
            decided_at="2026-12-22",
        ),
        dict(
            id="adr-0009-trust-model-contract-validation",
            identifier="ADR-0009",
            title="Модель доверия и валидация контрактов: interceptor в ядре, contract-validator и закрытие parse: x => x",
            summary="Тонкий interceptor в packages/kernel без валидатора, строгие декларативные схемы вместо parse: x => x/{} /any, системный плагин plugins/platform/contract-validator в режимах strict и boundary, fail-closed в ядре; in-process валидатор не граница безопасности, песочница/IPC — отдельный этап.",
            body=markdown("adr-0009.md"),
            tags=["kernel-v2", "trust", "contracts", "validation", "security", "ADR-0009"],
            status="accepted",
            context="Микроядро packages/kernel не должно тянуть ajv/TypeBox или new Function (потолок 999 LOC в 10 файлах, включая effects.ts, до 180 строк на файл), но сегодня OperationSpec принимает произвольную parse, включая parse: x => x и пустые схемы {}/any, поэтому лишнее поле { unexpected: 42 } проходит до обработчика. Внутренние вызовы подписанных системных плагинов нельзя нагружать глубокой валидацией на каждом горячем пути, но оставлять контрактный барьер только на внешней границе недостаточно.",
            decision="В packages/kernel — тонкий interceptor вокруг вызовов сервисов рядом с tracing.ts и политика доверия плагинов signed/untrusted рядом с capabilities.ts; при provide — лёгкая проверка полноты обязательных методов контракта; без ajv/TypeBox и new Function. packages/operation-spec и packages/contracts/operations перестают принимать parse: x => x, {} и any; схема операции должна быть строгой декларативной (движок выбирается для системного плагина, например предкомпилированный ajv или TypeBox, по ревью Архитектора), запрещает лишние поля и отказ при функциях, транзакциях и живых ссылках (включая stage(tx)); пользовательский validate может только дополнить проверку и отклонить данные, но не отменить валидатор. plugins/platform/contract-validator работает в strict (dev/CI — все вызовы, включая внутренние подписанные) и boundary (прод — внешние операции и неподписанные плагины на границе процесса). Fail-closed: неподписанный плагин без валидатора/изолятора не стартует (SANDBOX_UNAVAILABLE); для подписанных системных плагинов допустимо отсутствие валидатора в продакшене. In-process валидатор не изолирует враждебный код; полная изоляция (Bubblewrap + JSON IPC с лимитами и сквозным пробросом инициатора/прав через посредников, очереди и автоматизацию) — отдельный следующий этап. Ревью Архитектора до реализации обязательно.",
            consequences="Контрактный барьер появляется до слияния PR: заглушки parse: x => x, {} и any отклоняются при регистрации, негативный тест с validate: () => true не пропускает лишнее поле. В продакшене горячие пути подписанных системных плагинов не платят за глубокую валидацию, а внешние операции и неподписанные плагины защищены. Неподписанные плагины без валидатора/изолятора не стартуют (fail-closed). Требуется ревью Архитектора (затрагиваются packages/kernel и packages/plugin-api). На срезе 4d4ef9007 plugins/platform/contract-validator и политика доверия ещё отсутствуют; это утверждённая цель ALX-5303. Песочница/IPC остаётся отдельным объёмом.",
            date="2026-12-22",
            decision_reason="Владелец 22.12.2026 утвердил целевую модель («Да, подходит») для задачи ALX-5303.",
            decided_at="2026-12-22",
        ),
    ]
    adr_ids: dict[str, str] = {}
    for spec in adr_specs:
        existing = None
        try:
            got = invoke("adr.get", {"id": spec["id"]}).get("value")
            existing = got.get("entity") if isinstance(got, dict) else got
        except RuntimeError:
            existing = None
        if existing is None:
            payload = {
                "requestId": req_id("adr.create:" + spec["id"]),
                "id": spec["id"],
                "title": spec["title"],
                "summary": spec["summary"],
                "body": spec["body"],
                "tags": spec["tags"],
                "status": spec["status"],
                "context": spec["context"],
                "decision": spec["decision"],
                "consequences": spec["consequences"],
                "date": spec["date"],
                "identifier": spec["identifier"],
                "decision_reason": spec["decision_reason"],
                "decided_at": spec["decided_at"],
            }
            invoke("adr.create", payload)
            got = invoke("adr.get", {"id": spec["id"]}).get("value")
            existing = got.get("entity") if isinstance(got, dict) else None
            if existing is None:
                raise RuntimeError(f"adr.create did not persist: {spec['id']}")
        else:
            patch = {}
            for k in (
                "title",
                "summary",
                "body",
                "tags",
                "status",
                "context",
                "decision",
                "consequences",
                "date",
                "identifier",
                "decision_reason",
                "decided_at",
            ):
                if existing.get(k) != spec[k]:
                    patch[k] = spec[k]
            if patch:
                invoke(
                    "adr.update",
                    {
                        "requestId": req_id(f"adr.update:{spec['id']}:{existing.get('version')}"),
                        "id": spec["id"],
                        "expectedVersion": existing.get("version", 1),
                        "patch": patch,
                    },
                )
                got = invoke("adr.get", {"id": spec["id"]}).get("value")
                existing = got.get("entity") if isinstance(got, dict) else existing
        adr_ids[spec["identifier"]] = existing["id"]
        print(f"adr {spec['identifier']} -> {existing['id']}")

    # ------------------------------------------------------------ tasks
    task_specs = [
        dict(
            id="task-alx-4682",
            externalKey="ALX-4682",
            title="madarch kernel-v2 (Этап 2): PostgreSQL, проверка TypeGraph (S1–S5), операции и права",
            summary="Эпик этапа 2 (внешняя задача Multica, 22.12.2026: in_progress, high). Содержит ALX-5284, ALX-5285, ALX-5303 и другие задачи; архитектура и решения — документ architecture/kernel-v2, ADR-0008, ADR-0009.",
            tags=["alx", "kernel-v2", "epic", "postgres", "graph"],
            status="in_progress",
            priority="high",
        ),
        dict(
            id="task-alx-5284",
            externalKey="ALX-5284",
            title="Авторизация в PG (1/2): @madarch/contract-auth, plugins/storage/auth, plugins/auth/local, закрытие прав хоста, сессии и CLI",
            summary="Внешняя задача Multica (состояние на 22.12.2026: in_progress, urgent). Описана в ADR-0008.",
            tags=["alx", "kernel-v2", "auth", "postgres"],
            status="in_progress",
            priority="critical",
            assignee="Разработчик (L2-claude)",
        ),
        dict(
            id="task-alx-5285",
            externalKey="ALX-5285",
            title="Авторизация в PG (2/2): Streamable HTTP /mcp и MCP OAuth 2.1 (под кнопку «Войти» в OpenBot)",
            summary="Внешняя задача Multica (состояние на 22.12.2026: todo, high). Зависит от ALX-5284; описана в ADR-0008.",
            tags=["alx", "kernel-v2", "auth", "mcp", "oauth"],
            status="todo",
            priority="high",
            assignee="Разработчик (L2-claude)",
        ),
        dict(
            id="task-alx-5303",
            externalKey="ALX-5303",
            title="Модель доверия и валидация контрактов: interceptor в ядре, plugins/platform/contract-validator и закрытие parse: x => x",
            summary="Внешняя задача Multica (состояние на 22.12.2026: todo, high, ожидает ALX-5284, ALX-5285, ALX-5288, ALX-5289 и перекат стенда). Описана в ADR-0009.",
            tags=["alx", "kernel-v2", "trust", "contracts", "validation"],
            status="todo",
            priority="high",
        ),
    ]
    cause_id = None
    task_ids: dict[str, str] = {}
    for spec in task_specs:
        got = invoke("task.list", {"externalKey": spec["externalKey"], "tracker": "multica"}).get("value", {})
        items = got.get("items", [])
        if not items:
            if cause_id is None:
                key = {"identifier": "FR-KERNEL-V2-DELIVERY"}
                cause = value_of(invoke("requirement.resolve", key))
                if cause is None:
                    cause = value_of(invoke("requirement.create", {
                        **key,
                        "requestId": req_id("requirement.create:kernel-v2-delivery"),
                        "statement": "Поставить ядро v2 на PostgreSQL с авторизацией и проверкой контрактов.",
                    }))
                cause_id = cause["entity"]["id"]
            invoke(
                "task.create",
                {
                    "requestId": req_id("task.create:" + spec["externalKey"]),
                    "id": spec["id"],
                    "causeId": cause_id,
                    "title": spec["title"],
                    "summary": spec["summary"],
                    "tags": spec["tags"],
                    "status": spec["status"],
                    "priority": spec["priority"],
                    "tracker": "multica",
                    "externalKey": spec["externalKey"],
                    **({"assignee": spec["assignee"]} if spec.get("assignee") else {}),
                },
            )
            got = invoke("task.list", {"externalKey": spec["externalKey"], "tracker": "multica"}).get("value", {})
            items = got.get("items", [])
            if not items:
                raise RuntimeError(f"task.create did not persist: {spec['externalKey']}")
            entity = items[0]
        else:
            entity = items[0]
        task_ids[spec["externalKey"]] = entity["id"]
        print(f"task {spec['externalKey']} -> {entity['id']}")

    # ------------------------------------------------------------ relations
    active_component_names = [
        "packages/kernel",
        "packages/plugin-api",
        "packages/contracts/storage",
        "packages/contracts/graph",
        "packages/contracts/operations",
        "packages/contracts/auth",
        "packages/contracts/mcp",
        "packages/contracts/ai",
        "packages/contracts/ui",
        "packages/operation-scope",
        "packages/operation-spec",
        "packages/graph-query",
        "packages/entity-runtime",
        "plugins/storage/postgres",
        "plugins/storage/graph",
        "plugins/storage/ai",
        "plugins/storage/automation",
        "plugins/storage/auth",
        "plugins/storage/operation-receipts",
        "plugins/queue/pg-boss",
        "plugins/data/graph",
        "plugins/data/graph-operations",
        "plugins/auth/local",
        "plugins/platform/operations",
        "plugins/platform/events",
        "plugins/platform/automation",
        "plugins/platform/fill",
        "plugins/platform/ai",
        "plugins/ai/acp",
        "plugins/platform/translation",
        "plugins/platform/contract-validator",
        "plugins/interface/web",
        "plugins/interface/cli",
        "plugins/interface/mcp",
        "plugins/interface/webhooks",
        "plugins/view/catalog",
        "plugins/view/home",
        "plugins/view/logs",
        "plugins/view/settings",
        "plugins/entity/*",
        "plugins/ui/*",
        "plugins/renderer/*",
        "plugins/preset/*",
    ]
    all_components = {name: component_ids[name] for name in active_component_names}

    def link(prefix: str, rel: str, frm: str, to: str, note: str | None = None):
        payload = {
            "requestId": req_id(f"link:{prefix}:{rel}:{frm}:{to}"),
            "relationType": rel,
            "fromId": frm,
            "toId": to,
        }
        if note:
            payload["note"] = note
        invoke(f"{prefix}.relation.link", payload)

    # diagram describes every active component
    for name, cid in all_components.items():
        link("diagram", "describes", diagram_id, cid)

    # architecture document describes diagram, ADRs and active components
    link("document", "describes", doc_id, diagram_id)
    for identifier, aid in adr_ids.items():
        link("document", "describes", doc_id, aid)
    for name, cid in all_components.items():
        link("document", "describes", doc_id, cid)
    link("document", "partOf", doc_id, MILESTONE_ID)

    # ADRs: decisions and source decisions (partOf milestone is not allowed by the live stand's ADR schema yet)
    for rel, target in (("depends_on", "adr-0003-everything-is-a-plugin"), ("depends_on", "adr-0007-postgres-without-typegraph")):
        link("adr", rel, adr_ids["ADR-0008"], target)
    link("adr", "depends_on", adr_ids["ADR-0009"], "adr-0003-everything-is-a-plugin")
    link("adr", "decides", adr_ids["ADR-0008"], task_ids["ALX-5284"], "ALX-5284: Auth/AuthStore, storage/auth, auth/local, закрытие прав хоста")
    link("adr", "decides", adr_ids["ADR-0008"], task_ids["ALX-5285"], "ALX-5285: Streamable HTTP /mcp и MCP OAuth 2.1")
    link("adr", "decides", adr_ids["ADR-0009"], task_ids["ALX-5303"], "ALX-5303: interceptor в ядре и contract-validator")
    link("adr", "decides", adr_ids["ADR-0008"], task_ids["ALX-4682"], "ADR-0008 в эпике ALX-4682")
    link("adr", "decides", adr_ids["ADR-0009"], task_ids["ALX-4682"], "ADR-0009 в эпике ALX-4682")
    link("adr", "depends_on", adr_ids["ADR-0009"], adr_ids["ADR-0008"], "общая проверка auth.authenticate и Operations.forClient")
    for name in (
        "packages/contracts/auth",
        "plugins/storage/auth",
        "plugins/auth/local",
        "packages/operation-scope",
        "plugins/data/graph-operations",
        "plugins/interface/mcp",
        "plugins/interface/web",
        "plugins/view/settings",
        "packages/graph-query",
    ):
        link("adr", "depends_on", adr_ids["ADR-0008"], all_components[name])
    for name in (
        "packages/kernel",
        "packages/plugin-api",
        "packages/operation-spec",
        "packages/contracts/operations",
        "plugins/platform/contract-validator",
        "packages/entity-runtime",
        "plugins/storage/postgres",
        "plugins/storage/graph",
        "plugins/data/graph-operations",
    ):
        link("adr", "depends_on", adr_ids["ADR-0009"], all_components[name])

    # tasks: ownership and dependencies
    for key in ("ALX-5284", "ALX-5285", "ALX-5303"):
        link("task", "partOf", task_ids[key], MILESTONE_ID)
    link("task", "depends_on", task_ids["ALX-5285"], task_ids["ALX-5284"])
    link("task", "depends_on", task_ids["ALX-5303"], task_ids["ALX-5284"])
    link("task", "depends_on", task_ids["ALX-5303"], task_ids["ALX-5285"])

    # key component dependencies (declared in code/contracts)
    dep_edges = [
        ("packages/kernel", "packages/plugin-api"),
        ("packages/operation-scope", "packages/contracts/operations"),
        ("packages/operation-spec", "packages/contracts/operations"),
        ("packages/graph-query", "packages/contracts/graph"),
        ("packages/entity-runtime", "packages/contracts/graph"),
        ("packages/entity-runtime", "packages/contracts/operations"),
        ("plugins/storage/postgres", "packages/contracts/storage"),
        ("plugins/storage/graph", "packages/contracts/storage"),
        ("plugins/storage/graph", "packages/contracts/graph"),
        ("plugins/storage/ai", "packages/contracts/storage"),
        ("plugins/storage/ai", "packages/contracts/ai"),
        ("plugins/storage/automation", "packages/contracts/storage"),
        ("plugins/storage/auth", "packages/contracts/storage"),
        ("plugins/storage/auth", "packages/contracts/auth"),
        ("plugins/queue/pg-boss", "packages/contracts/storage"),
        ("plugins/data/graph", "packages/contracts/graph"),
        ("plugins/data/graph-operations", "packages/contracts/graph"),
        ("plugins/data/graph-operations", "packages/contracts/operations"),
        ("plugins/auth/local", "packages/contracts/auth"),
        ("plugins/auth/local", "packages/contracts/operations"),
        ("plugins/platform/operations", "packages/contracts/operations"),
        ("plugins/platform/ai", "packages/contracts/ai"),
        ("plugins/ai/acp", "packages/contracts/ai"),
        ("plugins/platform/translation", "packages/contracts/ai"),
        ("plugins/platform/fill", "packages/contracts/operations"),
        ("plugins/platform/fill", "packages/contracts/ai"),
        ("plugins/platform/automation", "packages/contracts/operations"),
        ("plugins/platform/contract-validator", "packages/contracts/operations"),
        ("plugins/platform/contract-validator", "packages/kernel"),
        ("plugins/interface/web", "packages/contracts/operations"),
        ("plugins/interface/web", "packages/contracts/ui"),
        ("plugins/interface/cli", "packages/contracts/operations"),
        ("plugins/interface/mcp", "packages/contracts/operations"),
        ("plugins/interface/mcp", "packages/contracts/mcp"),
        ("plugins/view/settings", "packages/contracts/ui"),
        ("plugins/view/settings", "packages/contracts/operations"),
        ("plugins/entity/*", "packages/contracts/graph"),
        ("plugins/entity/*", "packages/contracts/operations"),
        ("plugins/preset/*", "packages/contracts/graph"),
        ("plugins/preset/*", "packages/contracts/operations"),
        ("plugins/ui/*", "packages/contracts/ui"),
    ]
    def unlink_component_edge(from_id: str, to_id: str, relation_type: str = "depends_on"):
        got = invoke("component.get", {"id": from_id}).get("value") or {}
        active = any(
            e.get("relationType") == relation_type
            and e.get("fromId") == from_id
            and e.get("toId") == to_id
            and e.get("active")
            for e in got.get("outgoing", [])
        )
        if not active:
            return False
        invoke(
            "component.relation.unlink",
            {
                "requestId": req_id(f"unlink:component:{relation_type}:{from_id}:{to_id}"),
                "relationType": relation_type,
                "fromId": from_id,
                "toId": to_id,
            },
        )
        return True

    # Remove stale/incorrect dependency edges left by earlier publications.
    stale_dep_edges = [
        ("plugins/data/graph", "packages/contracts/storage"),
        ("plugins/platform/ai", "packages/contracts/storage"),
        ("packages/plugin-api", "packages/kernel"),
    ]
    for frm_name, to_name in stale_dep_edges:
        removed = unlink_component_edge(all_components[frm_name], all_components[to_name])
        print(f"unlink {frm_name} -> {to_name}: {'removed' if removed else 'already absent'}")

    for frm_name, to_name in dep_edges:
        link("component", "depends_on", all_components[frm_name], all_components[to_name])

    published = {
        "stand": STAND_URL,
        "ref": "origin/work/kernel-v2-stand",
        "commit": COMMIT,
        "diagram": diagram_id,
        "document": doc_id,
        "adrs": adr_ids,
        "tasks": task_ids,
        "components": component_ids,
    }
    (ROOT / "published.json").write_text(json.dumps(published, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"diagram": diagram_id, "document": doc_id, "adrs": adr_ids, "tasks": task_ids, "components": len(component_ids)}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
