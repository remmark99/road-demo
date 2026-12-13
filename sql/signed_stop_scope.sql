-- Customer inventory DB, owner only. Installation alone enables no policy.
BEGIN;
CREATE SCHEMA IF NOT EXISTS stop_license;
REVOKE ALL ON SCHEMA stop_license FROM PUBLIC;
CREATE TABLE IF NOT EXISTS stop_license.policy (
    singleton boolean PRIMARY KEY CHECK (singleton), scope jsonb, expires_at timestamptz, digest text,
    revision bigint NOT NULL DEFAULT 0
);
INSERT INTO stop_license.policy(singleton) VALUES (true) ON CONFLICT DO NOTHING;

-- Invoked ONLY by the installation operator with output of the verified-file tool.
CREATE OR REPLACE FUNCTION stop_license.activate(s jsonb, expiry timestamptz, credential_digest text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE ids integer[]; first_activation boolean;
BEGIN
    LOCK TABLE public.bus_stops, public.cameras IN SHARE ROW EXCLUSIVE MODE;
    SELECT scope IS NULL INTO STRICT first_activation FROM stop_license.policy FOR UPDATE;
    IF (expiry > clock_timestamp() AND credential_digest ~ '^[0-9a-f]{64}$' AND
        s->'max_cameras_per_stop' = '4' AND s->'max_controllers_per_stop' = '1' AND
        jsonb_typeof(s->'licensed_stop_ids') = 'array' AND jsonb_typeof(s->'legacy_camera_bindings') = 'array') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid signed stop policy';
    END IF;
    ids := ARRAY(SELECT jsonb_array_elements_text(s->'licensed_stop_ids')::int);
    IF cardinality(ids) <> (SELECT count(*) FROM public.bus_stops WHERE id = ANY(ids)) THEN
        RAISE EXCEPTION 'Licensed stop inventory mismatch';
    END IF;
    IF EXISTS (SELECT FROM public.cameras WHERE module='stops' AND bus_stop_id=ANY(ids) GROUP BY bus_stop_id HAVING count(*)>4) OR
       EXISTS (SELECT FROM public.bus_stops WHERE NOT(id=ANY(ids)) AND (has_controller OR nullif(btrim(ip_address),'') IS NOT NULL)) THEN
        RAISE EXCEPTION 'Review camera/controller inventory before activation';
    END IF;
    IF EXISTS (WITH actual AS (SELECT bus_stop_id AS stop_id,id AS camera_id FROM public.cameras
                 WHERE module='stops' AND bus_stop_id IS NOT NULL AND NOT(bus_stop_id=ANY(ids))),
               signed AS (SELECT * FROM jsonb_to_recordset(s->'legacy_camera_bindings') AS x(stop_id int,camera_id int))
               SELECT FROM actual a FULL JOIN signed s USING(stop_id,camera_id)
               WHERE s.camera_id IS NULL OR (first_activation AND a.camera_id IS NULL)) THEN
        RAISE EXCEPTION 'Legacy camera binding mismatch';
    END IF;
    UPDATE stop_license.policy SET scope=s,expires_at=expiry,digest=credential_digest,revision=revision+1;
END $$;

CREATE OR REPLACE FUNCTION stop_license.guard_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE p stop_license.policy; destination int;
BEGIN
    IF TG_TABLE_NAME='cameras' THEN
        IF NEW.module IS DISTINCT FROM 'stops' OR NEW.bus_stop_id IS NULL THEN RETURN NULL; END IF;
        IF TG_OP='UPDATE' AND (NEW.module,NEW.bus_stop_id,NEW.id,NEW.camera_index)
               IS NOT DISTINCT FROM (OLD.module,OLD.bus_stop_id,OLD.id,OLD.camera_index) THEN RETURN NULL; END IF;
        destination := NEW.bus_stop_id;
    ELSE
        IF NOT (coalesce(NEW.has_controller,false) OR nullif(btrim(NEW.ip_address),'') IS NOT NULL) THEN RETURN NULL; END IF;
        IF TG_OP='UPDATE' AND NEW.id=OLD.id AND (OLD.has_controller OR nullif(btrim(OLD.ip_address),'') IS NOT NULL) THEN RETURN NULL; END IF;
        destination := NEW.id;
    END IF;
    -- Rare allocation writes only (not polling/FOV). A real row UPDATE serializes
    -- allocations and makes stale repeatable-read snapshots abort, not undercount.
    UPDATE stop_license.policy SET revision=revision+1 WHERE singleton RETURNING * INTO STRICT p;
    IF p.scope IS NULL THEN RETURN NULL; END IF;
    IF clock_timestamp() >= p.expires_at THEN RAISE EXCEPTION 'Stop license expired'; END IF;
    IF NOT (p.scope->'licensed_stop_ids' @> to_jsonb(ARRAY[destination])) THEN
        RAISE EXCEPTION 'Camera/controller assignment outside licensed stops';
    END IF;
    IF TG_TABLE_NAME='cameras' AND (SELECT count(*) FROM public.cameras WHERE module='stops' AND bus_stop_id=destination)>4 THEN
        RAISE EXCEPTION 'Stop camera limit exceeded';
    END IF;
    -- Controller is one scalar slot per bus_stops primary key, not one per credential or IP.
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION stop_license.activate(jsonb,timestamptz,text), stop_license.guard_assignment() FROM PUBLIC;
DROP TRIGGER IF EXISTS signed_stop_camera_guard ON public.cameras;
CREATE TRIGGER signed_stop_camera_guard AFTER INSERT OR UPDATE ON public.cameras
 FOR EACH ROW EXECUTE FUNCTION stop_license.guard_assignment();
DROP TRIGGER IF EXISTS signed_stop_controller_guard ON public.bus_stops;
CREATE TRIGGER signed_stop_controller_guard AFTER INSERT OR UPDATE ON public.bus_stops
 FOR EACH ROW EXECUTE FUNCTION stop_license.guard_assignment();
-- Fingerprint only; never grant inventory writers access to the policy table.
CREATE OR REPLACE FUNCTION public.stop_scope_digest() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT digest FROM stop_license.policy WHERE singleton AND expires_at > now() $$;
REVOKE ALL ON FUNCTION public.stop_scope_digest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stop_scope_digest() TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
