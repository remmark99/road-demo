-- Журнал действий администратора: создание/изменение/удаление учётных записей
-- админки и правки «Параметров анализа» (pipeline_settings).
--
-- Заполняется приложением (админские маршруты, service role) — прямые изменения
-- в БД в журнал не попадают, для них нужен отдельный триггер (см. задачу).
-- Таблица только на запись для приложения и на чтение для админов: RLS включён,
-- anon/authenticated лишены доступа.
--
-- Идемпотентно, применяется до выката версии приложения, которая пишет журнал.

BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_audit_log (
    id           BIGSERIAL PRIMARY KEY,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor_id     UUID,          -- auth.users.id; NULL, если действие пришло не из админки
    actor_email  TEXT,          -- снимок: учётную запись могут удалить позже
    action       TEXT NOT NULL, -- user.create|user.update|user.delete|setting.update|setting.reset
    object_type  TEXT NOT NULL, -- user|setting
    object_id    TEXT,          -- uuid пользователя либо ключ параметра
    object_label TEXT,          -- email пользователя либо подпись параметра
    details      JSONB NOT NULL DEFAULT '{}'::jsonb, -- {before: …, after: …}
    result       TEXT NOT NULL CHECK (result IN ('success', 'error')),
    error        TEXT,          -- текст отказа при result = 'error'
    source       TEXT NOT NULL DEFAULT 'admin-api' CHECK (source IN ('admin-api', 'db-trigger')),
    ip           INET,
    user_agent   TEXT
);

CREATE INDEX IF NOT EXISTS admin_audit_log_created_at_idx ON public.admin_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_actor_idx ON public.admin_audit_log (actor_email);
CREATE INDEX IF NOT EXISTS admin_audit_log_object_idx ON public.admin_audit_log (object_type, object_id);

ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_audit_log FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.admin_audit_log_id_seq FROM anon, authenticated;
GRANT ALL ON public.admin_audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.admin_audit_log_id_seq TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
