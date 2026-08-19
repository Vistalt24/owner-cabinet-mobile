"""
Слой доступа к данным. Один и тот же контракт (класс с одинаковыми методами)
для двух реализаций:

- PostgresRepository — настоящая, для Neon (используется в реальном деплое,
  подключается по DATABASE_URL к схеме owner_cabinet). В этой сессии ни
  разу не вызывается против настоящей базы.

- SqliteRepository — ТОЛЬКО для локальных автоматических тестов (tests/).
  Схема — эквивалент миграции 001, переписанный на SQLite-синтаксис,
  с теми же ограничениями (UNIQUE operation_id, CHECK на status,
  атомарный CAS-апдейт). Никогда не используется в реальном деплое.

Все временные метки — только сервер (NOW() / CURRENT_TIMESTAMP), ни один
метод не принимает время как аргумент от вызывающего кода.
"""

from __future__ import annotations

import sqlite3
import uuid
from dataclasses import dataclass
from typing import Any, Literal

Answer = Literal["ACCEPTED", "REJECTED"]

# Код конфликта, который должен увидеть клиент при повторном ответе —
# фиксированное имя, на него полагается app.js.
STATE_CONFLICT = "STATE_CONFLICT"


@dataclass
class CreateResult:
    request_id: str
    status: str
    created_at: str
    is_new: bool  # False — это была идемпотентная переигровка operation_id


@dataclass
class AnswerResult:
    ok: bool
    request_id: str | None = None
    status: str | None = None
    answered_at: str | None = None
    error: str | None = None  # STATE_CONFLICT | not_found


class SqliteRepository:
    """Только для tests/. Не используется в реальном API-деплое."""

    SCHEMA = """
    CREATE TABLE IF NOT EXISTS owner_requests (
        request_id           TEXT PRIMARY KEY,
        operation_id          TEXT NOT NULL UNIQUE,
        answer_operation_id   TEXT,
        source                TEXT NOT NULL CHECK (source IN ('oleg','steven','communicator')),
        project               TEXT NOT NULL,
        summary               TEXT NOT NULL,
        detail                TEXT,
        status                TEXT NOT NULL DEFAULT 'ASK' CHECK (status IN ('ASK','ACCEPTED','REJECTED')),
        owner_answer          TEXT,
        created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        answered_at           TEXT
    );
    """

    def __init__(self, path: str = ":memory:"):
        # timeout + busy_timeout: под конкурентной записью от двух потоков
        # (см. тест конкурентного CAS-ответа) SQLite ждёт освобождения
        # блокировки вместо немедленной ошибки "database is locked".
        self.conn = sqlite3.connect(path, timeout=5.0)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.execute("PRAGMA busy_timeout = 5000")
        self.conn.executescript(self.SCHEMA)
        self.conn.commit()

    def create_request(
        self, operation_id: str, source: str, project: str, summary: str, detail: str | None
    ) -> CreateResult:
        cur = self.conn.cursor()

        existing = cur.execute(
            "SELECT request_id, status, created_at FROM owner_requests WHERE operation_id = ?",
            (operation_id,),
        ).fetchone()
        if existing:
            return CreateResult(
                request_id=existing["request_id"],
                status=existing["status"],
                created_at=existing["created_at"],
                is_new=False,
            )

        request_id = str(uuid.uuid4())
        cur.execute(
            """
            INSERT INTO owner_requests
                (request_id, operation_id, source, project, summary, detail, status)
            VALUES (?, ?, ?, ?, ?, ?, 'ASK')
            """,
            (request_id, operation_id, source, project, summary, detail),
        )
        self.conn.commit()

        row = cur.execute(
            "SELECT request_id, status, created_at FROM owner_requests WHERE request_id = ?",
            (request_id,),
        ).fetchone()
        return CreateResult(
            request_id=row["request_id"], status=row["status"], created_at=row["created_at"], is_new=True
        )

    def get_request(self, request_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM owner_requests WHERE request_id = ?", (request_id,)
        ).fetchone()
        return dict(row) if row else None

    def list_active_requests(self) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM owner_requests WHERE status = 'ASK' ORDER BY created_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]

    def list_recent_events_source(self, limit: int = 20) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM owner_requests ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        return [dict(r) for r in rows]

    def answer_request(self, request_id: str, answer: Answer, answer_operation_id: str) -> AnswerResult:
        cur = self.conn.cursor()

        # Идемпотентная переигровка: тот же answer_operation_id на тот же
        # запрос — вернуть прежний результат, не считать конфликтом.
        existing = cur.execute(
            """
            SELECT request_id, status, answered_at FROM owner_requests
            WHERE request_id = ? AND answer_operation_id = ?
            """,
            (request_id, answer_operation_id),
        ).fetchone()
        if existing:
            return AnswerResult(
                ok=True,
                request_id=existing["request_id"],
                status=existing["status"],
                answered_at=existing["answered_at"],
            )

        # Атомарный CAS: обновляем, только если всё ещё ASK.
        cur.execute(
            """
            UPDATE owner_requests
            SET status = ?, owner_answer = ?, answer_operation_id = ?,
                answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE request_id = ? AND status = 'ASK'
            """,
            (answer, answer, answer_operation_id, request_id),
        )
        self.conn.commit()

        if cur.rowcount == 0:
            row = cur.execute(
                "SELECT request_id FROM owner_requests WHERE request_id = ?", (request_id,)
            ).fetchone()
            if row is None:
                return AnswerResult(ok=False, error="not_found")
            return AnswerResult(ok=False, error=STATE_CONFLICT)

        row = cur.execute(
            "SELECT request_id, status, answered_at FROM owner_requests WHERE request_id = ?",
            (request_id,),
        ).fetchone()
        return AnswerResult(
            ok=True, request_id=row["request_id"], status=row["status"], answered_at=row["answered_at"]
        )


class PostgresRepository:
    """
    Настоящая реализация для Neon. Использует psycopg (уже применяется в
    Communicator/backend, тот же паттерн). НЕ вызывалась ни разу против
    реальной базы в этой сессии — только код, готовый к будущему деплою.
    """

    def __init__(self, database_url: str):
        self.database_url = database_url

    def _connect(self):
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(self.database_url, row_factory=dict_row, autocommit=True)

    def create_request(
        self, operation_id: str, source: str, project: str, summary: str, detail: str | None
    ) -> CreateResult:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO owner_cabinet.owner_requests
                    (operation_id, source, project, summary, detail, status)
                VALUES (%s, %s, %s, %s, %s, 'ASK')
                ON CONFLICT (operation_id) DO NOTHING
                RETURNING request_id, status, created_at
                """,
                (operation_id, source, project, summary, detail),
            )
            row = cur.fetchone()
            if row:
                return CreateResult(
                    request_id=str(row["request_id"]),
                    status=row["status"],
                    created_at=row["created_at"].isoformat(),
                    is_new=True,
                )

            # operation_id уже существовал — идемпотентная переигровка.
            cur.execute(
                "SELECT request_id, status, created_at FROM owner_cabinet.owner_requests WHERE operation_id = %s",
                (operation_id,),
            )
            row = cur.fetchone()
            return CreateResult(
                request_id=str(row["request_id"]),
                status=row["status"],
                created_at=row["created_at"].isoformat(),
                is_new=False,
            )

    def get_request(self, request_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM owner_cabinet.owner_requests WHERE request_id = %s", (request_id,)
            )
            row = cur.fetchone()
            return dict(row) if row else None

    def list_active_requests(self) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM owner_cabinet.owner_requests WHERE status = 'ASK' ORDER BY created_at DESC"
            )
            return [dict(r) for r in cur.fetchall()]

    def list_recent_events_source(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM owner_cabinet.owner_requests ORDER BY created_at DESC LIMIT %s", (limit,)
            )
            return [dict(r) for r in cur.fetchall()]

    def answer_request(self, request_id: str, answer: Answer, answer_operation_id: str) -> AnswerResult:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT request_id, status, answered_at FROM owner_cabinet.owner_requests
                WHERE request_id = %s AND answer_operation_id = %s
                """,
                (request_id, answer_operation_id),
            )
            existing = cur.fetchone()
            if existing:
                return AnswerResult(
                    ok=True,
                    request_id=str(existing["request_id"]),
                    status=existing["status"],
                    answered_at=existing["answered_at"].isoformat(),
                )

            cur.execute(
                """
                UPDATE owner_cabinet.owner_requests
                SET status = %s, owner_answer = %s, answer_operation_id = %s, answered_at = now()
                WHERE request_id = %s AND status = 'ASK'
                RETURNING request_id, status, answered_at
                """,
                (answer, answer, answer_operation_id, request_id),
            )
            row = cur.fetchone()
            if row is None:
                cur.execute(
                    "SELECT request_id FROM owner_cabinet.owner_requests WHERE request_id = %s",
                    (request_id,),
                )
                if cur.fetchone() is None:
                    return AnswerResult(ok=False, error="not_found")
                return AnswerResult(ok=False, error=STATE_CONFLICT)

            return AnswerResult(
                ok=True,
                request_id=str(row["request_id"]),
                status=row["status"],
                answered_at=row["answered_at"].isoformat(),
            )
