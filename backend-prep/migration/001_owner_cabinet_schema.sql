-- =========================================================================
-- Owner Cabinet — изолированная схема для минимального рабочего контура.
--
-- ПРИМЕНЯТЬ ТОЛЬКО на выделенной Neon-ветке "owner-cabinet",
-- НИКОГДА на ветке main / базе knowledge-library.
--
-- Эта миграция НЕ была применена ни к одной базе — только подготовлена.
-- =========================================================================

CREATE SCHEMA IF NOT EXISTS owner_cabinet;

-- gen_random_uuid() — из расширения pgcrypto, обычно уже включено в Neon.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE owner_cabinet.owner_requests (
    request_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    -- Идемпотентность создания: повтор с тем же operation_id не создаёт
    -- вторую запись (см. запрос INSERT ... ON CONFLICT в api/repository.py).
    operation_id   uuid NOT NULL UNIQUE,

    -- Идемпотентность и трассируемость ответа владельца: если ответ
    -- отправлен повторно с тем же answer_operation_id, запрос не должен
    -- считаться "уже отвеченным чужим действием".
    answer_operation_id uuid,

    source         text NOT NULL CHECK (source IN ('oleg', 'steven', 'communicator')),
    project        text NOT NULL,
    summary        text NOT NULL,
    detail         text,

    status         text NOT NULL DEFAULT 'ASK'
                   CHECK (status IN ('ASK', 'ACCEPTED', 'REJECTED')),
    owner_answer   text,

    -- Все временные метки — только сервер (NOW()), никогда не принимаются
    -- от клиента ни при создании, ни при ответе.
    created_at     timestamptz NOT NULL DEFAULT now(),
    answered_at    timestamptz,

    CONSTRAINT answered_fields_consistent CHECK (
        (status = 'ASK' AND answered_at IS NULL AND owner_answer IS NULL AND answer_operation_id IS NULL)
        OR
        (status IN ('ACCEPTED', 'REJECTED') AND answered_at IS NOT NULL AND owner_answer IS NOT NULL)
    )
);

CREATE INDEX idx_owner_requests_status     ON owner_cabinet.owner_requests (status);
CREATE INDEX idx_owner_requests_created_at ON owner_cabinet.owner_requests (created_at DESC);

-- -------------------------------------------------------------------------
-- Непривилегированная роль для API. НЕ ADMIN. Доступ только к новой схеме,
-- ни к public, ни к каким-либо таблицам knowledge-library.
-- -------------------------------------------------------------------------

-- Пароль сгенерировать отдельно (см. DEPLOYMENT_NOTES.md — "Секреты"),
-- сюда подставить перед фактическим применением на ветке owner-cabinet.
CREATE ROLE owner_cabinet_api LOGIN PASSWORD '<GENERATE_BEFORE_APPLYING>';

GRANT USAGE ON SCHEMA owner_cabinet TO owner_cabinet_api;
GRANT SELECT, INSERT, UPDATE ON owner_cabinet.owner_requests TO owner_cabinet_api;

-- Явный запрет остаётся действовать по умолчанию (Postgres не выдаёт прав
-- автоматически) — эта строка документирует намерение, а не меняет поведение:
-- REVOKE ALL ON SCHEMA public FROM owner_cabinet_api;  -- уже так по умолчанию

-- -------------------------------------------------------------------------
-- Откат (не выполнять сейчас — только для справки):
--   DROP SCHEMA owner_cabinet CASCADE;
--   DROP ROLE owner_cabinet_api;
-- Либо полное удаление ветки owner-cabinet в Neon Console.
-- -------------------------------------------------------------------------
