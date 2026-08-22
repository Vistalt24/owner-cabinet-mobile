"""
Owner Cabinet API — минимальный сквозной контур.

    POST /owner-requests               — создание запроса        (AGENT_TOKEN)
    GET  /dashboard                    — чтение состояния        (OWNER_TOKEN)
    POST /owner-requests/{id}/answer   — ответ владельца         (OWNER_TOKEN)
    GET  /owner-requests/{id}          — чтение решения агентом  (AGENT_TOKEN)
    POST /work-sessions/start          — начать рабочую сессию   (OWNER_TOKEN)
    POST /work-sessions/stop           — закончить сессию        (OWNER_TOKEN)
    GET  /work-sessions/summary        — суммы за период         (OWNER_TOKEN)
    GET  /api/push/config              — публичный VAPID-ключ    (OWNER_TOKEN)
    POST /api/push/subscriptions       — подписка на push        (OWNER_TOKEN)
    DELETE /api/push/subscriptions/{id} — отписка от push        (OWNER_TOKEN)

Push-эндпоинты и D1-таблица push_subscriptions — см. PUSH_API_SPEC.md
(в owner-cabinet-mobile) и migration/003_push_subscriptions.sql. Ни разу не
вызывались против настоящего push-провайдера в этой сессии — см.
push_sender.py и DEPLOYMENT_NOTES.md.

Очередь задач (GET /tasks) сознательно НЕ реализована в этой версии — см.
раздел "Очередь задач" в конце файла и DEPLOYMENT_NOTES.md.

GET /dashboard больше НЕ публичный — закрыт OWNER_TOKEN.
CORS разрешён только для https://vistalt24.github.io.

Ни разу не запускался против настоящего Neon и не развёрнут на живом
хостинге Кабинета владельца (тот управляется отдельно и вне доступа этой
сессии — см. STATUS.md/README). Для реального деплоя нужен DATABASE_URL,
указывающий на роль owner_cabinet_api (см. migration/001, migration/002).
Локальные автоматические тесты (tests/) используют SqliteRepository.
"""

from __future__ import annotations

import os
import re
from datetime import datetime, timedelta, timezone

from flask import Flask, jsonify, request

from auth import require_role
from identity import InvalidTaskIdentity, compute_operation_id
from push_sender import WebPushSender
from repository import STATE_CONFLICT, SqliteRepository

app = Flask(__name__)

UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)

ALLOWED_ORIGIN = "https://vistalt24.github.io"

MAX_SUMMARY_LENGTH = 300
MAX_DETAIL_LENGTH = 4000

# Статичное описание участников — write-пути для него в этом этапе нет.
WORKSPACES = [
    {"id": "communicator", "status": "RUNNING", "line": "Разбирает запросы от Стивена и Олега"},
    {"id": "steven", "status": "RUNNING", "line": "Выполняет текущую задачу"},
    {"id": "oleg", "status": "RUNNING", "line": "Выполняет текущую задачу"},
]

WORKSPACE_NAMES = {"communicator": "Коммуникатор", "steven": "Стивен", "oleg": "Олег"}
# Родительный падеж — только для конструкций "от <кого>" (см. _request_to_events).
# Хранится явным словарём, а не склоняется программно, потому что три имени —
# известный конечный список, а автоматическое склонение русских имён ненадёжно.
WORKSPACE_NAMES_GENITIVE = {"communicator": "Коммуникатора", "steven": "Стивена", "oleg": "Олега"}


def get_repository():
    """
    В реальном деплое здесь будет PostgresRepository(os.environ["DATABASE_URL"]).
    Для локального запуска/тестов используется файловый или in-memory SQLite,
    заданный через переменную OWNER_CABINET_SQLITE_PATH.
    """
    sqlite_path = os.getenv("OWNER_CABINET_SQLITE_PATH")
    if sqlite_path:
        return SqliteRepository(sqlite_path)

    database_url = os.getenv("DATABASE_URL")
    if database_url:
        from repository import PostgresRepository

        return PostgresRepository(database_url)

    raise RuntimeError("Не задан ни DATABASE_URL, ни OWNER_CABINET_SQLITE_PATH")


# Module-level override point for tests (mirrors get_repository()'s env-var
# override) — tests assign app.push_sender_override to a fake PushSender
# instead of monkeypatching this factory directly.
push_sender_override = None


def get_push_sender():
    if push_sender_override is not None:
        return push_sender_override
    return WebPushSender()


def _is_valid_uuid(value: str) -> bool:
    return bool(UUID_RE.match(value or ""))


def _request_to_dashboard_item(row: dict) -> dict:
    return {
        "id": row["request_id"],
        "workspace": row["source"],
        "summary": row["summary"],
        "status": row["status"],
        "createdAt": row["created_at"],
    }


def _request_to_events(row: dict) -> list[dict]:
    name = WORKSPACE_NAMES.get(row["source"], row["source"])
    events = [
        {
            "actor": row["source"],
            "text": f"{name} создал запрос: {row['summary']}",
            "time": row["created_at"],
        }
    ]
    if row["status"] != "ASK" and row.get("answered_at"):
        verb = "принял" if row["status"] == "ACCEPTED" else "отклонил"
        genitive = WORKSPACE_NAMES_GENITIVE.get(row["source"], row["source"])
        events.append(
            {
                "actor": row["source"],
                "text": f"Владелец {verb} запрос от {genitive}",
                "time": row["answered_at"],
            }
        )
    return events


# -----------------------------------------------------------------------
# CORS — разрешён только один origin, только для настоящих браузерных
# запросов. Preflight (OPTIONS) обрабатывается отдельно, без авторизации
# (браузер никогда не шлёт Authorization на preflight).
# -----------------------------------------------------------------------


@app.after_request
def add_cors_headers(response):
    origin = request.headers.get("Origin")
    if origin == ALLOWED_ORIGIN:
        response.headers["Access-Control-Allow-Origin"] = ALLOWED_ORIGIN
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        response.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        response.headers["Vary"] = "Origin"
    return response


@app.route("/dashboard", methods=["OPTIONS"])
@app.route("/owner-requests", methods=["OPTIONS"])
@app.route("/owner-requests/<request_id>", methods=["OPTIONS"])
@app.route("/owner-requests/<request_id>/answer", methods=["OPTIONS"])
@app.route("/work-sessions/start", methods=["OPTIONS"])
@app.route("/work-sessions/stop", methods=["OPTIONS"])
@app.route("/work-sessions/summary", methods=["OPTIONS"])
@app.route("/api/push/config", methods=["OPTIONS"])
@app.route("/api/push/subscriptions", methods=["OPTIONS"])
@app.route("/api/push/subscriptions/<subscription_id>", methods=["OPTIONS"])
def cors_preflight(request_id=None, subscription_id=None):
    return ("", 204)


# -----------------------------------------------------------------------
# Push — см. PUSH_API_SPEC.md. Обязательное правило: сбой доставки push
# никогда не должен ронять создание самого owner_request (см. вызов ниже,
# внутри try/except на каждую подписку по отдельности).
# -----------------------------------------------------------------------

MAX_PUSH_BODY_LENGTH = 200


def _notify_push_for_new_request(repo, request_id: str, summary: str, source: str, created_at: str) -> None:
    sender = get_push_sender()
    subscriptions = repo.list_enabled_push_subscriptions()
    if not subscriptions:
        return

    name = WORKSPACE_NAMES.get(source, source)
    truncated = summary if len(summary) <= MAX_PUSH_BODY_LENGTH else summary[: MAX_PUSH_BODY_LENGTH - 1] + "…"
    # created_at — то же серверное значение (NOW()), что уже вернул
    # repo.create_request(); ни один вызывающий код здесь не придумывает
    # собственное время. Оба backend'а (Postgres .isoformat(), SQLite
    # strftime) начинаются с YYYY-MM-DDTHH:MM, поэтому срез строки надёжен
    # без парсинга ISO 8601/часовых поясов.
    time_hhmm = created_at[11:16]
    body = f"{time_hhmm} — {truncated}"
    payload = {
        "type": "OWNER_REQUEST",
        "request_id": request_id,
        "title": f"Новый запрос от {name}",
        "body": body,
        "url": f"./index.html?owner=1&request_id={request_id}",
    }

    for sub in subscriptions:
        subscription_info = {
            "endpoint": sub["endpoint"],
            "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
        }
        try:
            result = sender.send(subscription_info, payload)
        except Exception:  # noqa: BLE001 — a push provider failing must
            # never fail the owner_request creation itself (spec: "не ронять
            # создание самого owner_request из-за сбоя push").
            repo.record_push_failure(sub["id"])
            continue

        if result.ok:
            repo.record_push_success(sub["id"])
        else:
            repo.record_push_failure(sub["id"], disable_now=result.should_disable)


# -----------------------------------------------------------------------
# Эндпоинты
# -----------------------------------------------------------------------


@app.post("/owner-requests")
@require_role("AGENT")
def create_owner_request():
    repo = get_repository()
    body = request.get_json(silent=True) or {}

    project_id = body.get("project_id")
    task_id = body.get("task_id")
    human_request_id = body.get("human_request_id")
    source = body.get("source")
    project = body.get("project")
    summary = body.get("summary")
    detail = body.get("detail")

    # Три обязательных значения от Коммуникатора. Отсутствие хотя бы
    # одного — отказ без создания записи и БЕЗ случайного fallback.
    try:
        operation_id = compute_operation_id(project_id, task_id, human_request_id)
    except InvalidTaskIdentity:
        return jsonify({"error": "INVALID_TASK_IDENTITY"}), 400

    if source not in ("oleg", "steven", "communicator"):
        return jsonify({"error": "invalid_source"}), 400
    if not project or not summary:
        return jsonify({"error": "missing_fields"}), 400
    if len(summary) > MAX_SUMMARY_LENGTH:
        return jsonify({"error": "summary_too_long", "max_length": MAX_SUMMARY_LENGTH}), 400
    if detail and len(detail) > MAX_DETAIL_LENGTH:
        return jsonify({"error": "detail_too_long", "max_length": MAX_DETAIL_LENGTH}), 400

    result = repo.create_request(operation_id, source, project, summary, detail)

    # Push отправляется ТОЛЬКО при реально новой записи (is_new), не при
    # идемпотентной переигровке operation_id — см. PUSH_API_SPEC.md.
    if result.is_new:
        _notify_push_for_new_request(repo, result.request_id, summary, source, result.created_at)

    return (
        jsonify(
            {
                "request_id": result.request_id,
                "status": result.status,
                "created_at": result.created_at,
                "operation_id": operation_id,  # для прозрачности/отладки, не секрет
            }
        ),
        200 if not result.is_new else 201,
    )


@app.get("/dashboard")
@require_role("OWNER")
def get_dashboard():
    repo = get_repository()
    active = repo.list_active_requests()
    recent = repo.list_recent_events_source(limit=20)

    events = []
    for row in recent:
        events.extend(_request_to_events(row))
    events.sort(key=lambda e: e["time"], reverse=True)

    return jsonify(
        {
            "meta": {"source": "live"},
            "workspaces": WORKSPACES,
            "ownerRequests": [_request_to_dashboard_item(r) for r in active],
            "events": events[:20],
        }
    )


@app.post("/owner-requests/<request_id>/answer")
@require_role("OWNER")
def answer_owner_request(request_id: str):
    if not _is_valid_uuid(request_id):
        return jsonify({"error": "invalid_request_id"}), 400

    repo = get_repository()
    body = request.get_json(silent=True) or {}

    answer = body.get("answer")
    answer_operation_id = body.get("operation_id")

    if answer not in ("ACCEPTED", "REJECTED"):
        return jsonify({"error": "invalid_answer"}), 400
    if not _is_valid_uuid(answer_operation_id):
        return jsonify({"error": "invalid_operation_id"}), 400

    result = repo.answer_request(request_id, answer, answer_operation_id)

    if not result.ok:
        if result.error == "not_found":
            return jsonify({"error": "not_found"}), 404
        # STATE_CONFLICT — запрос уже был отвечен другим действием раньше.
        return jsonify({"error": STATE_CONFLICT}), 409

    return jsonify({"request_id": result.request_id, "status": result.status, "answered_at": result.answered_at})


@app.get("/owner-requests/<request_id>")
@require_role("AGENT")
def get_owner_request(request_id: str):
    if not _is_valid_uuid(request_id):
        return jsonify({"error": "invalid_request_id"}), 400

    repo = get_repository()
    row = repo.get_request(request_id)
    if row is None:
        return jsonify({"error": "not_found"}), 404

    return jsonify(
        {
            "request_id": row["request_id"],
            "status": row["status"],
            "owner_answer": row.get("owner_answer"),
            "answered_at": row.get("answered_at"),
        }
    )


# -----------------------------------------------------------------------
# Push-подписки — все три только для роли OWNER (см. PUSH_API_SPEC.md).
# -----------------------------------------------------------------------


@app.get("/api/push/config")
@require_role("OWNER")
def push_config():
    vapid_public_key = os.getenv("VAPID_PUBLIC_KEY")
    if not vapid_public_key:
        # Сервер не сконфигурирован для push — та же схема ошибки, что и
        # require_role для отсутствующего токена роли (auth.py).
        return jsonify({"error": "server_not_configured"}), 500
    return jsonify({"vapid_public_key": vapid_public_key})


@app.post("/api/push/subscriptions")
@require_role("OWNER")
def create_push_subscription():
    repo = get_repository()
    body = request.get_json(silent=True) or {}

    endpoint = body.get("endpoint")
    keys = body.get("keys") or {}
    p256dh = keys.get("p256dh")
    auth_key = keys.get("auth")
    user_agent = body.get("user_agent")
    device_name = body.get("device_name")

    if not endpoint or not p256dh or not auth_key:
        return jsonify({"error": "missing_fields"}), 400

    subscription_id, is_new = repo.upsert_push_subscription(
        endpoint=endpoint, p256dh=p256dh, auth=auth_key,
        user_agent=user_agent, device_name=device_name,
    )
    return jsonify({"subscription_id": subscription_id}), 201 if is_new else 200


@app.delete("/api/push/subscriptions/<subscription_id>")
@require_role("OWNER")
def delete_push_subscription(subscription_id: str):
    if not _is_valid_uuid(subscription_id):
        return jsonify({"error": "invalid_subscription_id"}), 400

    repo = get_repository()
    deleted = repo.delete_push_subscription(subscription_id)
    if not deleted:
        # 404, не 403, для и "не найдено", и "не твоя" — не подтверждаем
        # существование чужого id (см. PUSH_API_SPEC.md).
        return jsonify({"error": "not_found"}), 404
    return ("", 204)


# -----------------------------------------------------------------------
# Рабочее время
# -----------------------------------------------------------------------

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _period_start(period: str) -> str:
    """Возвращает ISO-строку начала периода в UTC — сервер решает, что
    такое "сегодня"/"неделя"/"месяц", не клиент."""
    now = datetime.now(timezone.utc)
    if period == "today":
        start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    elif period == "week":
        start = (now - timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    elif period == "month":
        start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    else:
        raise ValueError("invalid_period")
    return start.isoformat()


def _session_to_json(row: dict) -> dict:
    return {"id": row["id"], "started_at": row["started_at"]}


@app.post("/work-sessions/start")
@require_role("OWNER")
def start_work_session():
    repo = get_repository()
    session = repo.start_work_session()
    return jsonify({"id": session["id"], "started_at": session["started_at"], "status": session["status"]}), 200


@app.post("/work-sessions/stop")
@require_role("OWNER")
def stop_work_session():
    repo = get_repository()
    session = repo.stop_work_session()
    if session is None:
        return jsonify({"error": "no_active_session"}), 409
    return (
        jsonify(
            {
                "id": session["id"],
                "started_at": session["started_at"],
                "ended_at": session["ended_at"],
                "duration_seconds": session["duration_seconds"],
                "status": session["status"],
            }
        ),
        200,
    )


@app.get("/work-sessions/summary")
@require_role("OWNER")
def work_sessions_summary():
    repo = get_repository()
    period = request.args.get("period")
    date_from = request.args.get("from")
    date_to = request.args.get("to")

    if date_from or date_to:
        if not (date_from and date_to and DATE_RE.match(date_from) and DATE_RE.match(date_to)):
            return jsonify({"error": "invalid_period"}), 400
        since = f"{date_from}T00:00:00.000Z"
    elif period in ("today", "week", "month"):
        since = _period_start(period)
    else:
        return jsonify({"error": "invalid_period"}), 400

    total_seconds = repo.get_work_time_summary(since)
    active = repo.get_active_work_session()

    return jsonify(
        {
            "period_seconds": total_seconds,
            "today_seconds": repo.get_work_time_summary(_period_start("today")),
            "week_seconds": repo.get_work_time_summary(_period_start("week")),
            "month_seconds": repo.get_work_time_summary(_period_start("month")),
            "active_session": _session_to_json(active) if active else None,
        }
    )


# -----------------------------------------------------------------------
# Очередь задач — НЕ реализована здесь.
#
# По архитектурному решению владельца очередь задач принадлежит Core и
# рабочей памяти Коммуникатора (см. docs/memory/COMMUNICATOR_WORKING_MEMORY_
# ARCHITECTURE_V3.md в Vistalt24/communicator). Кабинет владельца не создаёт
# собственное хранилище/зеркало задач до утверждения контракта синхронизации.
# Контракт будущего read-only чтения задокументирован в DEPLOYMENT_NOTES.md
# ("Будущий контракт: очередь задач"), но НЕ развёрнут: ни таблицы, ни
# эндпоинта GET /tasks в этой версии нет.
# -----------------------------------------------------------------------


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5100, debug=False)
