"""
Owner Cabinet API — минимальный сквозной контур.

    POST /owner-requests               — создание запроса        (AGENT_TOKEN)
    GET  /dashboard                    — чтение состояния        (OWNER_TOKEN)
    POST /owner-requests/{id}/answer   — ответ владельца         (OWNER_TOKEN)
    GET  /owner-requests/{id}          — чтение решения агентом  (AGENT_TOKEN)
    POST /work-sessions/start          — начать рабочую сессию   (OWNER_TOKEN)
    POST /work-sessions/stop           — закончить сессию        (OWNER_TOKEN)
    GET  /work-sessions/summary        — суммы за период         (OWNER_TOKEN)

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
def cors_preflight(request_id=None):
    return ("", 204)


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
