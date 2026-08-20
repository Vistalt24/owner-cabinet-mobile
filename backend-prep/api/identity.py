"""
Вычисление operation_id из трёх обязательных значений, которые
предоставляет Коммуникатор: project_id, task_id, human_request_id.

Никаких других входных данных (GITHUB_RUN_ID, текст задачи, имя
компьютера, время) в формуле нет — поэтому результат одинаков независимо
от того, какой это по счёту прогон workflow и на каком компьютере он
выполняется. Разные вопросы в рамках одной задачи обязаны иметь разные
human_request_id — и, следовательно, разные operation_id.
"""

from __future__ import annotations

import uuid


class InvalidTaskIdentity(Exception):
    """Хотя бы одно из трёх обязательных значений отсутствует/пустое."""


def _is_valid_part(value) -> bool:
    return isinstance(value, str) and value.strip() != ""


def compute_operation_id(project_id: str, task_id: str, human_request_id: str) -> str:
    if not (_is_valid_part(project_id) and _is_valid_part(task_id) and _is_valid_part(human_request_id)):
        raise InvalidTaskIdentity()

    basis = f"{project_id}:{task_id}:{human_request_id}"
    return str(uuid.uuid5(uuid.NAMESPACE_URL, basis))
