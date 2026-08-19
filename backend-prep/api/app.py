"""
Owner Cabinet API — минимальный сквозной контур.

4 эндпоинта:
    POST /owner-requests               — создание запроса        (AGENT_TOKEN)
    GET  /dashboard                    — чтение состояния        (OWNER_TOKEN)
    POST /owner-requests/{id}/answer   — ответ владельца         (OWNER_TOKEN)
    GET  /owner-requests/{id}          — чтение решения агентом  (AGENT_TOKEN)

GET /dashboard больше НЕ публичный — закрыт OWNER_TOKEN.
CORS разрешён только для https://vistalt24.github.io.

Ни разу не запускался против настоящего Neon. Для реального деплоя нужен
DATABASE_URL, указывающий на роль owner_cabinet_api (см. migration/001).
Локальные автоматические тесты (tests/) используют SqliteRepository.
"""

from __future__ import annotations

import os
import re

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
        events.append(
            {
                "actor": row["source"],
                "text": f"Владелец {verb} запрос от {name}",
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


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5100, debug=False)
