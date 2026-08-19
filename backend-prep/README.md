# Owner Cabinet API — подготовка (не развёрнуто)

Эта папка НЕ является git-репозиторием и не находится внутри какого-либо
существующего репозитория — специально, чтобы ничего отсюда не могло быть
случайно закоммичено. Ничего из содержимого не применялось к Neon, не
разворачивалось в Cloudflare, не пушилось в Git.

## Структура

- `migration/001_owner_cabinet_schema.sql` — SQL для Neon-ветки `owner-cabinet` (не применялся)
- `api/` — код Flask API (4 эндпоинта), готов к деплою, ни разу не запускался против настоящего Neon
  - `app.py`, `repository.py` (Postgres + Sqlite-реализации), `auth.py`, `identity.py` (вычисление operation_id)
  - `requirements.txt`, `.env.example`
- `tests/test_api.py` — 15 автоматических тестов (включая настоящий конкурентный CAS-тест через
  фоновый HTTP-сервер), **реально запущены локально против SQLite**, все прошли (см. отчёт в чате)
- `patches/app.js.patch` — точный патч для `Communicator/app.js` (не применён)
- `patches/agent_connect.py.patch` — точный патч для `agent_connect.py` (не применён)
- `DEPLOYMENT_NOTES.md` — секреты, план развёртывания, оценка времени, риски

## Как запустить тесты повторно

```
python tests/test_api.py
```

Использует только stdlib + Flask (уже есть в `Communicator/.venv`), создаёт
временный SQLite-файл, полностью удаляется после теста.
