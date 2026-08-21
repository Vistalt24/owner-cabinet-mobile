# Owner Cabinet API — подготовка (не развёрнуто)

Эта папка НЕ является git-репозиторием и не находится внутри какого-либо
существующего репозитория — специально, чтобы ничего отсюда не могло быть
случайно закоммичено. Ничего из содержимого не применялось к Neon, не
разворачивалось в Cloudflare, не пушилось в Git.

## Структура

- `migration/001_owner_cabinet_schema.sql` — SQL для Neon-ветки `owner-cabinet` (не применялся)
- `migration/002_work_sessions_and_tasks.sql` — рабочее время, очередь задач, флаг `is_diagnostic`
  на `owner_requests` (не применялся)
- `migration/003_push_subscriptions.sql` — таблица `push_subscriptions` для Web Push (см.
  `PUSH_API_SPEC.md` в `owner-cabinet-mobile`); не применялся
- `api/` — код Flask API (11 эндпоинтов, включая 3 push), готов к деплою, ни разу не запускался
  против настоящего Neon и не развёрнут на живом хостинге Кабинета владельца (тот управляется
  отдельно, вне доступа этой рабочей папки — см. DEPLOYMENT_NOTES.md, раздел «Ограничение доступа
  к развёртыванию»)
  - `app.py`, `repository.py` (Postgres + Sqlite-реализации), `auth.py`, `identity.py` (вычисление operation_id)
  - `push_sender.py` — отправка Web Push (VAPID); реальная реализация (`WebPushSender`, через
    `pywebpush`) ни разу не вызывалась против настоящего push-провайдера — только тесты через fake
  - `requirements.txt`, `.env.example`
- `tests/test_api.py` — 38 автоматических тестов (включая настоящий конкурентный CAS-тест через
  фоновый HTTP-сервер и 15 push-тестов через fake `PushSender`), **реально запущены локально против
  SQLite**, все прошли
- `patches/app.js.patch` — точный патч для `Communicator/app.js` (не применён)
- `patches/agent_connect.py.patch` — точный патч для `agent_connect.py` (не применён)
- `DEPLOYMENT_NOTES.md` — секреты, план развёртывания, оценка времени, риски

## Как запустить тесты повторно

```
python tests/test_api.py
```

Использует только stdlib + Flask (уже есть в `Communicator/.venv`), создаёт
временный SQLite-файл, полностью удаляется после теста.
