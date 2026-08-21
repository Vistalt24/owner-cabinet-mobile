"""
Отправка Web Push — по спецификации PUSH_API_SPEC.md.

Реализация отправки отделена от Flask-маршрутов тем же способом, что и
Communicator/block4/github_client.py отделяет транспорт от бизнес-логики:
`PushSender` — порт (Protocol), `WebPushSender` — реальная реализация
(pywebpush), тесты подставляют fake-реализацию. Ни разу не вызывалась
против настоящего push-провайдера в этой сессии — см. DEPLOYMENT_NOTES.md.

Приватный VAPID-ключ читается из окружения (VAPID_PRIVATE_KEY) только этим
модулем и никогда не логируется/не возвращается ни в одном ответе API —
см. GET /api/push/config в app.py, которое отдаёт только публичный ключ.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class PushSendResult:
    ok: bool
    # True только когда провайдер push вернул 404/410 (подписка мертва —
    # см. PUSH_API_SPEC.md, раздел про failure_count/enabled=false).
    should_disable: bool
    error: str | None = None


class PushSender(Protocol):
    def send(self, subscription: dict, payload: dict) -> PushSendResult: ...


class WebPushSender:
    """Реальная реализация — требует пакет `pywebpush` (см. requirements.txt)
    и VAPID_PRIVATE_KEY/VAPID_PUBLIC_KEY/VAPID_CLAIM_EMAIL в окружении.
    Не вызывалась ни разу против настоящего push-провайдера — только код,
    готовый к будущему деплою, тем же принципом, что и PostgresRepository.
    """

    def __init__(
        self,
        vapid_private_key: str | None = None,
        vapid_claim_email: str | None = None,
    ):
        self._vapid_private_key = vapid_private_key or os.getenv("VAPID_PRIVATE_KEY")
        self._vapid_claim_email = vapid_claim_email or os.getenv("VAPID_CLAIM_EMAIL")

    def send(self, subscription: dict, payload: dict) -> PushSendResult:
        import json

        from pywebpush import WebPushException, webpush

        if not self._vapid_private_key or not self._vapid_claim_email:
            return PushSendResult(ok=False, should_disable=False, error="vapid_not_configured")

        try:
            webpush(
                subscription_info=subscription,
                data=json.dumps(payload),
                vapid_private_key=self._vapid_private_key,
                vapid_claims={"sub": f"mailto:{self._vapid_claim_email}"},
            )
            return PushSendResult(ok=True, should_disable=False)
        except WebPushException as exc:
            status_code = getattr(exc.response, "status_code", None)
            if status_code in (404, 410):
                return PushSendResult(ok=False, should_disable=True, error=str(status_code))
            return PushSendResult(ok=False, should_disable=False, error=str(exc))
