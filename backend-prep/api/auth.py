"""
Проверка токенов доступа с разделением ролей.

Два токена, разные права:
    AGENT_TOKEN  — POST /owner-requests, GET /owner-requests/{id}
    OWNER_TOKEN  — GET /dashboard, POST /owner-requests/{id}/answer

Правило кодов ошибок:
    401 — токен отсутствует ИЛИ не совпадает ни с одним известным токеном;
    403 — токен действителен, но принадлежит другой роли, не той, что
          требуется для этого маршрута.

Ни значение токена, ни заголовок Authorization целиком нигде в этом файле
не передаются в print()/logging — только сравниваются. Стандартный лог
доступа Werkzeug/Flask по умолчанию пишет строку запроса ("METHOD /path
HTTP/1.1" status), не заголовки — значения токенов туда не попадают.
"""

from __future__ import annotations

import hmac
import os
from functools import wraps

from flask import jsonify, request

ROLE_ENV_VARS = {"AGENT": "AGENT_TOKEN", "OWNER": "OWNER_TOKEN"}


def _load_token(env_name: str) -> str | None:
    value = os.getenv(env_name)
    return value.strip() if value and value.strip() else None


def _extract_bearer_token() -> str | None:
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return None
    token = header[len("Bearer "):].strip()
    return token or None


def _constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def _identify_role(token: str) -> str | None:
    """Возвращает 'AGENT' / 'OWNER', если токен совпал с соответствующим
    известным значением, иначе None (токен не распознан вообще)."""
    for role, env_name in ROLE_ENV_VARS.items():
        expected = _load_token(env_name)
        if expected and _constant_time_equals(token, expected):
            return role
    return None


def require_role(required_role: str):
    """
    Декоратор для маршрута Flask. required_role — 'AGENT' или 'OWNER'.

    - нет заголовка / токен не совпал ни с одним известным значением -> 401
    - токен совпал, но с ролью, отличной от required_role            -> 403
    - токен совпал с required_role                                   -> пропускает дальше
    """

    def decorator(view_func):
        @wraps(view_func)
        def wrapped(*args, **kwargs):
            expected_env = ROLE_ENV_VARS[required_role]
            if not _load_token(expected_env):
                # Сервер не сконфигурирован для этой роли — ошибка деплоя.
                return jsonify({"error": "server_not_configured"}), 500

            provided = _extract_bearer_token()
            if not provided:
                return jsonify({"error": "unauthorized"}), 401

            role = _identify_role(provided)
            if role is None:
                return jsonify({"error": "unauthorized"}), 401
            if role != required_role:
                return jsonify({"error": "forbidden"}), 403

            return view_func(*args, **kwargs)

        return wrapped

    return decorator
