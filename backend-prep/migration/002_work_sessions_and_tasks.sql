-- =========================================================================
-- Owner Cabinet — рабочее время, очередь задач, диагностический флаг.
--
-- ПРИМЕНЯТЬ ТОЛЬКО на той же выделенной Neon-ветке "owner-cabinet",
-- ПОСЛЕ 001_owner_cabinet_schema.sql. НИКОГДА на main / knowledge-library.
--
-- Эта миграция НЕ была применена ни к одной базе — только подготовлена.
-- Она же служит примером точной схемы, представленной владельцу перед
-- реализацией (см. STATUS.md).
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. Диагностический флаг на уже существующей таблице owner_requests.
-- -------------------------------------------------------------------------

ALTER TABLE owner_cabinet.owner_requests
    ADD COLUMN is_diagnostic boolean NOT NULL DEFAULT false;

CREATE INDEX idx_owner_requests_is_diagnostic ON owner_cabinet.owner_requests (is_diagnostic);

-- Два уже известных диагностических запроса — точные request_id, найденные
-- и подтверждённые в этой сессии (не текстовое совпадение, а прямая
-- проверка через GET /owner-requests/{id} и /dashboard):
--   628e01a7-15a8-4e78-8738-12112d117d04  — "ua diag"
--   b3e3c715-95c4-4e45-a6d3-7063bf82aa2b  — "??????????? 403" (испорченная кодировка)
-- Они НЕ удаляются, только исключаются из пользовательской ленты.
UPDATE owner_cabinet.owner_requests
SET is_diagnostic = true
WHERE request_id IN (
    '628e01a7-15a8-4e78-8738-12112d117d04',
    'b3e3c715-95c4-4e45-a6d3-7063bf82aa2b'
);

-- -------------------------------------------------------------------------
-- 2. Рабочее время.
-- -------------------------------------------------------------------------

CREATE TABLE owner_cabinet.work_sessions (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    -- MVP — один владелец; колонка оставлена для будущего мульти-owner
    -- без миграции схемы заново.
    owner_id          text NOT NULL DEFAULT 'owner',

    -- Только сервер (now()) — клиент никогда не передаёт время начала/конца.
    started_at        timestamptz NOT NULL DEFAULT now(),
    ended_at          timestamptz,
    duration_seconds  integer,

    status            text NOT NULL CHECK (status IN ('ACTIVE', 'COMPLETED')),

    CONSTRAINT work_session_fields_consistent CHECK (
        (status = 'ACTIVE' AND ended_at IS NULL AND duration_seconds IS NULL)
        OR
        (status = 'COMPLETED' AND ended_at IS NOT NULL AND duration_seconds IS NOT NULL)
    )
);

-- Гарантия "только одна активная сессия" на уровне БД, а не только в коде
-- API — атомарно отклоняет параллельную вторую вставку ACTIVE.
CREATE UNIQUE INDEX one_active_session_per_owner
    ON owner_cabinet.work_sessions (owner_id)
    WHERE status = 'ACTIVE';

CREATE INDEX idx_work_sessions_started_at ON owner_cabinet.work_sessions (started_at DESC);

-- -------------------------------------------------------------------------
-- 3. Очередь задач — read-only зеркало.
--
-- Кабинет владельца НЕ является источником истины для задач. Источник
-- истины — рабочая память Коммуникатора (см.
-- docs/memory/COMMUNICATOR_WORKING_MEMORY_ARCHITECTURE_V3.md в
-- репозитории Vistalt24/communicator: Git+Neon, lease/checkpoint модель,
-- раздел "6. Состояние задачи"). Способ подключения на следующем этапе:
-- Коммуникатор (или отдельный синхронизирующий процесс на его стороне)
-- периодически выполняет UPSERT в owner_cabinet.tasks по внешнему id
-- задачи из своей рабочей памяти — Кабинет владельца сам ничего не
-- вычисляет и не хранит как единственный источник, только отображает
-- зеркало. На этом этапе (только чтение, без источника) таблица создаётся
-- пустой — вымышленные задачи в неё не вставляются.
-- -------------------------------------------------------------------------

CREATE TABLE owner_cabinet.tasks (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title       text NOT NULL,
    project     text NOT NULL,
    assignee    text,
    status      text NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),

    -- Помечает происхождение строки — на этом этапе всегда локальное
    -- ручное значение; после подключения синхронизации будет, например,
    -- 'communicator_working_memory'.
    source      text NOT NULL DEFAULT 'owner_cabinet_local'
);

CREATE INDEX idx_tasks_project ON owner_cabinet.tasks (project);
CREATE INDEX idx_tasks_status  ON owner_cabinet.tasks (status);

-- -------------------------------------------------------------------------
-- 4. Права роли owner_cabinet_api (та же непривилегированная роль из 001).
-- -------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON owner_cabinet.work_sessions TO owner_cabinet_api;
GRANT SELECT ON owner_cabinet.tasks TO owner_cabinet_api;
-- Пока Кабинет только читает задачи — INSERT/UPDATE на tasks роли API
-- сознательно не выдаются; их получит будущий процесс синхронизации
-- Коммуникатора отдельной ролью, не owner_cabinet_api.

-- -------------------------------------------------------------------------
-- Откат (не выполнять сейчас — только для справки):
--   DROP TABLE owner_cabinet.work_sessions;
--   DROP TABLE owner_cabinet.tasks;
--   ALTER TABLE owner_cabinet.owner_requests DROP COLUMN is_diagnostic;
-- -------------------------------------------------------------------------
