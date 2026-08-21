-- =========================================================================
-- Owner Cabinet — Web Push подписки (см. PUSH_API_SPEC.md).
--
-- ПРИМЕНЯТЬ ТОЛЬКО на той же выделенной Neon-ветке "owner-cabinet",
-- ПОСЛЕ 001_owner_cabinet_schema.sql и 002_work_sessions_and_diagnostic_flag.sql.
-- НИКОГДА на main / knowledge-library.
--
-- Эта миграция НЕ была применена ни к одной базе — только подготовлена.
-- Живая продакшн-версия Кабинета владельца сегодня хранит данные в
-- Cloudflare D1, не в Neon (см. DEPLOYMENT_NOTES.md) — эта миграция
-- нацелена на будущее состояние (Neon), тем же способом, что и 001/002;
-- SQLite/D1-совместимый эквивалент этой схемы уже описан в
-- PUSH_API_SPEC.md и реализован для локальных тестов в
-- api/repository.py::SqliteRepository.SCHEMA.
-- =========================================================================

CREATE TABLE owner_cabinet.push_subscriptions (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    -- MVP — один владелец; колонка оставлена для будущего мульти-owner
    -- без миграции схемы заново (тот же паттерн, что work_sessions.owner_id).
    owner_id          text NOT NULL DEFAULT 'owner',

    -- То, что браузер возвращает из PushSubscription.toJSON() — endpoint
    -- уникален (идемпотентность POST /api/push/subscriptions на уровне БД,
    -- не только в коде приложения).
    endpoint          text NOT NULL UNIQUE,
    p256dh            text NOT NULL,
    auth              text NOT NULL,

    user_agent        text,
    device_name       text,

    enabled           boolean NOT NULL DEFAULT true,

    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    last_success_at   timestamptz,

    -- Увеличивается при каждой неудачной доставке; после
    -- PUSH_FAILURE_DISABLE_THRESHOLD (см. api/repository.py) подряд неудач
    -- enabled выставляется false автоматически, не дожидаясь 404/410 от
    -- push-провайдера — см. api/push_sender.py и PUSH_API_SPEC.md.
    failure_count     integer NOT NULL DEFAULT 0
);

CREATE INDEX idx_push_subscriptions_owner_enabled
    ON owner_cabinet.push_subscriptions (owner_id, enabled);

GRANT SELECT, INSERT, UPDATE, DELETE ON owner_cabinet.push_subscriptions TO owner_cabinet_api;

-- -------------------------------------------------------------------------
-- Откат (не выполнять сейчас — только для справки):
--   DROP TABLE owner_cabinet.push_subscriptions;
-- -------------------------------------------------------------------------
