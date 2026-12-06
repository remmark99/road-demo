BEGIN;

-- Apply the entire transaction before rolling out the producer or map client.
-- See sql/map_stop_heatmap_rollout.md for evidence import and verification.
CREATE EXTENSION IF NOT EXISTS btree_gist;
-- The extension may already be installed in Supabase's extensions schema.
SET LOCAL search_path = pg_catalog, public, extensions;
CREATE SCHEMA IF NOT EXISTS heatmap_private;
REVOKE ALL ON SCHEMA heatmap_private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA heatmap_private TO authenticated, service_role;

-- One attested primary camera and inventory stop for a complete, bounded epoch.
-- Never seed from today's inventory and never extend coverage by extrapolation.
CREATE TABLE IF NOT EXISTS heatmap_private.primary_camera_epochs (
    location_id text NOT NULL CHECK (btrim(location_id) <> ''),
    source_camera_index integer NOT NULL CHECK (source_camera_index >= 0),
    bus_stop_id integer NOT NULL CHECK (bus_stop_id > 0),
    valid_from timestamptz NOT NULL CHECK (isfinite(valid_from)),
    valid_to timestamptz NOT NULL CHECK (isfinite(valid_to) AND valid_to > valid_from AND valid_to <= statement_timestamp()),
    PRIMARY KEY (location_id, valid_from),
    EXCLUDE USING gist (location_id WITH =, tstzrange(valid_from, valid_to, '[)') WITH &&),
    EXCLUDE USING gist (source_camera_index WITH =, tstzrange(valid_from, valid_to, '[)') WITH &&)
);
REVOKE ALL ON heatmap_private.primary_camera_epochs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON heatmap_private.primary_camera_epochs TO authenticated, service_role;

-- Match map_inventory_history.sql; never elevate the caller's profile or source reads.
CREATE OR REPLACE FUNCTION heatmap_private.can_read_stops() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
    IF current_user = 'service_role' THEN RETURN true; END IF;
    RETURN EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()
        AND (role = 'admin' OR 'stops' = ANY(modules)));
END;
$$;
REVOKE ALL ON FUNCTION heatmap_private.can_read_stops() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION heatmap_private.can_read_stops() TO authenticated, service_role;

ALTER TABLE heatmap_private.primary_camera_epochs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS heatmap_epoch_read ON heatmap_private.primary_camera_epochs;
CREATE POLICY heatmap_epoch_read ON heatmap_private.primary_camera_epochs FOR SELECT
    TO authenticated, service_role USING ((SELECT heatmap_private.can_read_stops()));

CREATE OR REPLACE FUNCTION heatmap_private.reject_epoch_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION 'Primary camera epochs are append-only';
END;
$$;
REVOKE ALL ON FUNCTION heatmap_private.reject_epoch_change() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS immutable_epoch ON heatmap_private.primary_camera_epochs;
CREATE TRIGGER immutable_epoch BEFORE UPDATE OR DELETE OR TRUNCATE
    ON heatmap_private.primary_camera_epochs FOR EACH STATEMENT
    EXECUTE FUNCTION heatmap_private.reject_epoch_change();

-- Live enrollment is a separate, disposable assertion. It cannot be backdated.
CREATE TABLE IF NOT EXISTS heatmap_private.live_primary (
    source_camera_index integer PRIMARY KEY,
    location_id text NOT NULL UNIQUE CHECK (btrim(location_id) <> ''),
    bus_stop_id integer NOT NULL,
    verified_from timestamptz NOT NULL
);
REVOKE ALL ON heatmap_private.live_primary FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION heatmap_private.enroll_primary(p_site text, p_camera integer, p_stop integer)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM 1 FROM public.cameras c WHERE c.module = 'stops' AND c.camera_index = p_camera
        AND c.bus_stop_id = p_stop FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Primary does not match stop inventory'; END IF;
    INSERT INTO heatmap_private.live_primary VALUES (p_camera, p_site, p_stop, clock_timestamp())
        ON CONFLICT (source_camera_index) DO NOTHING;
    IF NOT EXISTS (SELECT FROM heatmap_private.live_primary WHERE source_camera_index = p_camera
        AND location_id = p_site AND bus_stop_id = p_stop) THEN
        RAISE EXCEPTION 'Revoke previous primary enrollment first';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION heatmap_private.enroll_primary(text,integer,integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION heatmap_private.invalidate_primary() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        DELETE FROM heatmap_private.live_primary;
    ELSIF TG_OP = 'DELETE' OR ROW(NEW.camera_index, NEW.module, NEW.bus_stop_id)
                            IS DISTINCT FROM ROW(OLD.camera_index, OLD.module, OLD.bus_stop_id) THEN
        DELETE FROM heatmap_private.live_primary WHERE source_camera_index = OLD.camera_index;
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION heatmap_private.invalidate_primary() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS invalidate_heatmap_primary ON public.cameras;
CREATE TRIGGER invalidate_heatmap_primary AFTER DELETE OR UPDATE OF camera_index, module, bus_stop_id
    ON public.cameras FOR EACH ROW EXECUTE FUNCTION heatmap_private.invalidate_primary();
DROP TRIGGER IF EXISTS clear_heatmap_primaries ON public.cameras;
CREATE TRIGGER clear_heatmap_primaries AFTER TRUNCATE ON public.cameras
    FOR EACH STATEMENT EXECUTE FUNCTION heatmap_private.invalidate_primary();

-- On #84 every existing row predates the source column. If upgrading an
-- intermediate schema instead, its existing NULLs are ambiguous: fail closed.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.busyness_windows'::regclass
                   AND attname = 'source_camera_index' AND NOT attisdropped) THEN
        ALTER TABLE public.busyness_windows ADD COLUMN source_camera_index bigint,
            ADD COLUMN source_camera_omitted boolean NOT NULL DEFAULT true;
    ELSE
        ALTER TABLE public.busyness_windows ADD COLUMN IF NOT EXISTS source_camera_omitted boolean NOT NULL DEFAULT false;
        IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.busyness_windows'::regclass
                   AND attname = 'source_camera_index' AND atttypid = 'integer'::regtype AND NOT attisdropped) THEN
            ALTER TABLE public.busyness_windows ALTER COLUMN source_camera_index TYPE bigint;
        END IF;
    END IF;
END;
$$;
-- Transport-only DEFAULT outside the producer's signed int32 domain. The
-- trigger consumes it before storage. No valid or invalid int32 aliases it.
ALTER TABLE public.busyness_windows
    ALTER COLUMN source_camera_index SET DEFAULT -9223372036854775808,
    ALTER COLUMN source_camera_omitted SET DEFAULT false,
    ADD COLUMN IF NOT EXISTS source_bus_stop_id integer;

-- Keep archive validation proportional to intersecting evidence, not all windows.
-- A zero-length capture (or an old frozen row with no end) attests its start instant.
CREATE INDEX IF NOT EXISTS heatmap_snapshot_site_time ON public.busyness_windows
    USING gist (location_id, tstzrange(window_start, greatest(window_start, window_end),
             CASE WHEN window_end > window_start THEN '[)' ELSE '[]' END))
    WHERE source_bus_stop_id IS NOT NULL AND window_start IS NOT NULL;
CREATE INDEX IF NOT EXISTS heatmap_snapshot_camera_time ON public.busyness_windows
    USING gist (source_camera_index, tstzrange(window_start, greatest(window_start, window_end),
             CASE WHEN window_end > window_start THEN '[)' ELSE '[]' END))
    WHERE source_bus_stop_id IS NOT NULL AND window_start IS NOT NULL;

CREATE OR REPLACE FUNCTION heatmap_private.check_epoch_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog SET row_security = off AS $$
BEGIN
    -- Wait for in-flight capture/enrollment/revocation and hold through commit.
    -- VOLATILE trigger queries then see the commits we waited for at READ COMMITTED.
    IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
        RAISE EXCEPTION 'Import epochs at READ COMMITTED' USING ERRCODE = '25000';
    END IF;
    LOCK TABLE public.busyness_windows, heatmap_private.live_primary IN SHARE MODE;
    IF EXISTS (SELECT FROM heatmap_private.live_primary b
        WHERE (b.location_id = NEW.location_id OR b.source_camera_index = NEW.source_camera_index)
          AND b.verified_from < NEW.valid_to
          AND (b.location_id, b.source_camera_index, b.bus_stop_id) IS DISTINCT FROM
              (NEW.location_id, NEW.source_camera_index, NEW.bus_stop_id)) THEN
        RAISE EXCEPTION 'Epoch contradicts active primary verification' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT FROM public.busyness_windows w
        WHERE (w.location_id = NEW.location_id OR w.source_camera_index = NEW.source_camera_index)
          AND w.source_bus_stop_id IS NOT NULL AND w.window_start IS NOT NULL
          AND tstzrange(w.window_start, greatest(w.window_start, w.window_end),
             CASE WHEN w.window_end > w.window_start THEN '[)' ELSE '[]' END) && tstzrange(NEW.valid_from, NEW.valid_to, '[)')
          AND (w.location_id, w.source_camera_index, w.source_bus_stop_id) IS DISTINCT FROM
              (NEW.location_id, NEW.source_camera_index, NEW.bus_stop_id)) THEN
        RAISE EXCEPTION 'Epoch contradicts captured stop snapshot' USING ERRCODE = '23514';
    END IF;
    RETURN NULL; -- AFTER trigger
END;
$$;
DROP TRIGGER IF EXISTS check_epoch_evidence ON heatmap_private.primary_camera_epochs;
CREATE TRIGGER check_epoch_evidence AFTER INSERT ON heatmap_private.primary_camera_epochs
    FOR EACH ROW EXECUTE FUNCTION heatmap_private.check_epoch_evidence();

CREATE OR REPLACE FUNCTION heatmap_private.snapshot_window_stop() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF ROW(NEW.location_id, NEW.window_start, NEW.window_end, NEW.source_camera_index, NEW.source_bus_stop_id, NEW.source_camera_omitted)
           IS DISTINCT FROM ROW(OLD.location_id, OLD.window_start, OLD.window_end, OLD.source_camera_index, OLD.source_bus_stop_id, OLD.source_camera_omitted) THEN
            RAISE EXCEPTION 'Window attribution is immutable';
        END IF;
    ELSE
        NEW.source_camera_omitted := NEW.source_camera_index IS NOT DISTINCT FROM -9223372036854775808;
        IF NEW.source_camera_omitted THEN NEW.source_camera_index := NULL; END IF;
        -- Discard caller-supplied stop ids. A replay uses capture time, not insert time.
        SELECT e.bus_stop_id INTO NEW.source_bus_stop_id
        FROM heatmap_private.primary_camera_epochs e
        WHERE e.location_id = NEW.location_id AND e.source_camera_index = NEW.source_camera_index
          AND NEW.window_start >= e.valid_from AND NEW.window_start < e.valid_to
          AND NEW.window_end BETWEEN NEW.window_start AND e.valid_to;
        IF NOT FOUND AND NEW.source_camera_index BETWEEN 0 AND 2147483647 THEN
            SELECT b.bus_stop_id INTO NEW.source_bus_stop_id
            FROM heatmap_private.live_primary b JOIN public.cameras c
                ON c.camera_index = b.source_camera_index AND c.module = 'stops' AND c.bus_stop_id = b.bus_stop_id
            WHERE b.source_camera_index = NEW.source_camera_index AND b.location_id = NEW.location_id
              AND NEW.window_start BETWEEN b.verified_from AND clock_timestamp()
              AND NEW.window_end BETWEEN NEW.window_start AND clock_timestamp()
            FOR SHARE OF c, b;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION heatmap_private.snapshot_window_stop() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS snapshot_window_stop ON public.busyness_windows;
CREATE TRIGGER snapshot_window_stop BEFORE INSERT OR UPDATE ON public.busyness_windows
    FOR EACH ROW EXECUTE FUNCTION heatmap_private.snapshot_window_stop();

CREATE OR REPLACE FUNCTION public.map_stop_alert_heatmap(
    p_from timestamptz, p_to timestamptz, p_types text[]
) RETURNS TABLE(bus_stop_id integer, alert_count bigint, by_type jsonb, max_severity double precision)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    -- Match ALERT_CATEGORIES.bus_stop_monitoring when no explicit filter is supplied.
    types text[] := CASE WHEN cardinality(p_types) > 0 THEN p_types ELSE
        ARRAY['smoking','lying_person','abandoned_object','dogs_without_people','bin_full','vandalism'] END;
BEGIN
    IF NOT heatmap_private.can_read_stops() THEN
        RAISE EXCEPTION 'Stops module access required' USING ERRCODE = '42501';
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
       OR p_to <= p_from OR p_to - p_from > interval '336 hours' THEN
        RAISE EXCEPTION 'Heatmap interval must be positive and at most 336 hours' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY
    WITH per_type AS (
        SELECT c.bus_stop_id, a.alert_type, count(a.alert_type) AS n, max(a.severity) AS severity
        FROM public.cameras c
        LEFT JOIN public.alerts a ON a.camera_index = c.camera_index
            AND a.timestamp >= p_from AND a.timestamp < p_to AND a.alert_type = ANY(types)
        WHERE c.bus_stop_id IS NOT NULL
        GROUP BY c.bus_stop_id, a.alert_type
    )
    SELECT t.bus_stop_id::integer, sum(t.n)::bigint,
           coalesce(jsonb_object_agg(t.alert_type, t.n) FILTER (WHERE t.alert_type IS NOT NULL), '{}'::jsonb),
           greatest(0::double precision, max(t.severity))
    FROM per_type t GROUP BY t.bus_stop_id;
END;
$$;

REVOKE ALL ON FUNCTION public.map_stop_alert_heatmap(timestamptz,timestamptz,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.map_stop_alert_heatmap(timestamptz,timestamptz,text[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.map_stop_occupancy_heatmap(p_from timestamptz, p_to timestamptz)
RETURNS TABLE(bus_stop_id integer, average_people double precision, peak_people integer, sample_count bigint)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
    IF NOT heatmap_private.can_read_stops() THEN
        RAISE EXCEPTION 'Stops module access required' USING ERRCODE = '42501';
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
       OR p_to <= p_from OR p_to - p_from > interval '336 hours' THEN
        RAISE EXCEPTION 'Heatmap interval must be positive and at most 336 hours' USING ERRCODE = '22023';
    END IF;

    RETURN QUERY
    -- Frozen snapshots win. Only omitted legacy identity permits a site-only match.
    WITH attributed AS (
        SELECT coalesce(w.source_bus_stop_id, e.bus_stop_id) AS stop_id,
               coalesce(w.person_count_avg, 0) AS people, w.person_count_max AS peak
        FROM public.busyness_windows w
        LEFT JOIN heatmap_private.primary_camera_epochs e
          ON w.source_bus_stop_id IS NULL AND e.location_id = w.location_id
         AND (w.source_camera_omitted OR w.source_camera_index = e.source_camera_index)
         AND w.window_start >= e.valid_from AND w.window_start < e.valid_to
         AND w.window_end BETWEEN w.window_start AND e.valid_to
        WHERE w.window_start >= p_from AND w.window_start < p_to
          AND isfinite(w.window_end) AND w.window_end >= w.window_start
    )
    SELECT a.stop_id, sum(a.people)::double precision / count(*)::double precision,
           greatest(0, max(a.peak)), count(*)
    FROM attributed a WHERE a.stop_id IS NOT NULL GROUP BY a.stop_id;
END;
$$;

REVOKE ALL ON FUNCTION public.map_stop_occupancy_heatmap(timestamptz,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.map_stop_occupancy_heatmap(timestamptz,timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
