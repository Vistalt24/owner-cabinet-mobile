-- =========================================================================
-- Owner Cabinet — рабочее время и диагностический флаг.
--
-- ПРИМЕНЯТЬ ТОЛЬКО на той же выделенной Neon-ветке "owner-cabinet",
-- ПОСЛЕ 001_owner_cabinet_schema.sql. НИКОГДА на main / knowledge-library.
--
-- Эта миграция НЕ была применена ни к одной базе — только подготовлена.
-- Очередь задач (tasks) в неё сознательно НЕ входит: по архитектурному
-- решению владельца очередь задач принадлежит Core и рабочей памяти
-- Коммуникатора, Кабинет не заводит собственное хранилище/зеркало задач
-- до утверждения контракта синхронизации. Контракт будущего чтения
-- задокументирован ниже, без создания таблицы.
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

GRANT SELECT, INSERT, UPDATE ON owner_cabinet.work_sessions TO owner_cabinet_api;

-- -------------------------------------------------------------------------
-- 3. Будущий контракт: очередь задач (ДОКУМЕНТАЦИЯ ТОЛЬКО, НЕ развёрнуто).
--
-- Источник истины — рабочая память Коммуникатора (см.
-- docs/memory/COMMUNICATOR_WORKING_MEMORY_ARCHITECTURE_V3.md в
-- репозитории Vistalt24/communicator, раздел "6. Состояние задачи").
-- Когда контракт синхронизации будет утверждён, ожидаемая форма записи:
--   id, title, project, assignee, status, updated_at, source
-- Наполнение — односторонний UPSERT со стороны Коммуникатора (или его
-- синхронизирующего процесса) по внешнему id задачи из его рабочей памяти;
-- Кабинет владельца остаётся read-only и не становится вторым источником
-- истины. До утверждения этого контракта ни таблица, ни эндпоинт GET
-- /tasks не создаются этой миграцией.
-- -------------------------------------------------------------------------

-- -------------------------------------------------------------------------
-- Откат (не выполнять сейчас — только для справки):
--   DROP TABLE owner_cabinet.work_sessions;
--   ALTER TABLE owner_cabinet.owner_requests DROP COLUMN is_diagnostic;
-- -------------------------------------------------------------------------
