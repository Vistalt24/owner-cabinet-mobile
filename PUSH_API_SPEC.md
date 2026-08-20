# Push API — спецификация для серверной реализации

Готовит Олег (frontend + PWA + эта спецификация). Реализует Коммуникатор
на живом API (ChatGPT Sites). Ничего из описанного здесь не применено —
ни к живой D1, ни к живому API. Frontend уже готов вызывать эти маршруты
и корректно обрабатывает их отсутствие (честные состояния "Ошибка
подключения" вместо падения).

## Новые эндпоинты

Все три — только для роли **OWNER** (тот же `OWNER_TOKEN`, что уже
используется для `/dashboard`, `/owner-requests/{id}/answer`,
`/work-sessions/*`). Без токена — `401`. С `AGENT_TOKEN` — `403`: агент
не имеет доступа к управлению подписками.

### `GET /api/push/config`

Возвращает публичный VAPID-ключ для `pushManager.subscribe()`.

Ответ `200`:
```json
{ "vapid_public_key": "<base64url строка>" }
```

Приватный VAPID-ключ **никогда** не возвращается и не появляется ни в
одном ответе API — хранится только как secret живого Site.

### `POST /api/push/subscriptions`

Тело запроса (ровно то, что браузер возвращает из `PushSubscription`):
```json
{
  "endpoint": "https://...",
  "keys": { "p256dh": "...", "auth": "..." },
  "user_agent": "Mozilla/5.0 ...",
  "device_name": "Кабинет владельца"
}
```

Идемпотентно по `endpoint` (`UNIQUE` в схеме ниже): повторная отправка
той же подписки — не ошибка, обновляет `updated_at`/`enabled=true` у
существующей строки, не создаёт вторую. Это осознанно: `app.js`
переотправляет текущую подписку при каждой успешной загрузке страницы
в owner-режиме, чтобы пережить `pushsubscriptionchange` без доступа
service worker'а к `OWNER_TOKEN` (см. комментарий в `service-worker.js`).

Ответ `200`/`201`:
```json
{ "subscription_id": "<uuid>" }
```

### `DELETE /api/push/subscriptions/{id}`

Отключает (или полностью удаляет — на усмотрение реализации; frontend
одинаково трактует `204`) подписку по `subscription_id`, полученному из
ответа `POST`. Ответ `204`. Владелец другой подписки не может удалить
чужую — `id` должен принадлежать тому же `owner_id`, иначе `404`, не `403`
(чтобы не подтверждать существование чужого `id`).

### Изменение `POST /owner-requests` (уже существующий, AGENT_TOKEN)

После **успешного создания новой** записи (`is_new = true` в терминах
уже существующего `create_request()` — то есть именно нового `ASK`, не
идемпотентной переигровки того же `operation_id`) — отправить push всем
`enabled=true` подпискам этого владельца.

Payload push-сообщения (шифруется/доставляется стандартным Web Push,
получает `service-worker.js` в событии `push`):
```json
{
  "type": "OWNER_REQUEST",
  "request_id": "<uuid запроса>",
  "title": "Новый запрос от <Имя>",
  "body": "<summary запроса, обрезанный до разумной длины>",
  "url": "./index.html?owner=1&request_id=<uuid запроса>"
}
```

**Правила, повторяющие уже действующую идемпотентность запросов:**
- Повторный `operation_id` (идемпотентная переигровка, `is_new = false`)
  — push **не отправляется** повторно.
- После того как владелец ответил (`ACCEPTED`/`REJECTED`) — push по этому
  запросу больше не отправляется (он и не должен: новый push шлётся
  только при создании, не при ответе).
- Если у подписки `p256dh`/`auth` протухли (провайдер push вернул `404`
  или `410` при попытке доставки) — пометить эту строку `enabled=false`
  вместо удаления (см. `failure_count`/`last_success_at` ниже), не
  ронять создание самого `owner_request` из-за сбоя push.

## D1-таблица (предложение, НЕ развёрнуто)

SQLite-совместимый синтаксис — применим к D1 напрямую, по аналогии с
`work_sessions`/`is_diagnostic` из предыдущего этапа.

```sql
CREATE TABLE push_subscriptions (
    id               TEXT PRIMARY KEY,
    owner_id         TEXT NOT NULL DEFAULT 'owner',
    endpoint         TEXT NOT NULL UNIQUE,
    p256dh           TEXT NOT NULL,
    auth             TEXT NOT NULL,
    user_agent       TEXT,
    device_name      TEXT,
    enabled          INTEGER NOT NULL DEFAULT 1,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_success_at  TEXT,
    failure_count    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_push_subscriptions_owner_enabled ON push_subscriptions (owner_id, enabled);
```

`failure_count` — увеличивать при каждой неудачной доставке; предлагаемое
пороговое правило (не обязательное, на усмотрение реализации): после N
подряд неудач (например, 5) выставлять `enabled=0` автоматически, не
дожидаясь `404`/`410` от push-провайдера — так подписки на давно закрытых
вкладках/удалённых установках PWA не копятся бесконечно.

## Безопасность (уже реализовано во frontend, здесь — что должен соблюдать backend)

- `OWNER_TOKEN` никогда не должен требоваться для доставки самого push
  (push идёт от сервера к push-провайдеру браузера, не через API Кабинета).
- Приватный VAPID-ключ — только secret живого Site, никогда не в ответе
  API, никогда в логах.
- `endpoint`/`p256dh`/`auth` — не логировать в открытом виде на сервере
  (это данные, идентифицирующие устройство владельца).
- CORS — тот же список, что уже есть: только `https://vistalt24.github.io`.

## Что уже готово на frontend (не требует правок под этот контракт)

- `service-worker.js` (`communicator-dashboard-v8`): обработчики `push`,
  `notificationclick`, `pushsubscriptionchange`.
- `app.js`: получение `GET /api/push/config`, `pushManager.subscribe()`,
  `POST /api/push/subscriptions`, `DELETE /api/push/subscriptions/{id}`,
  компактная настройка «Уведомления» с пятью состояниями, deep-link по
  `?request_id=`, идемпотентная переотправка текущей подписки при каждой
  загрузке (см. выше про `pushsubscriptionchange`).

До появления этих трёх эндпоинтов на живом API интерфейс честно
показывает состояние «Ошибка подключения» при попытке включить
уведомления — это ожидаемое, протестированное поведение, не баг.
