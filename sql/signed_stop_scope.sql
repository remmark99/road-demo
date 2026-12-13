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
DECLARE ids integer[];
BEGIN
    LOCK TABLE public.bus_stops, public.cameras IN SHARE ROW EXCLUSIVE MODE;
    IF (expiry > clock_timestamp() AND credential_digest ~ '^[0-9a-f]{64}$' AND
        s->'max_cameras_per_stop' = '4' AND s->'max_controllers_per_stop' = '1' AND
        jsonb_typeof(s->'licensed_stop_ids') = 'array' AND coalesce(s->'legacy_camera_bindings','[]'::jsonb) = '[]' AND
        NOT jsonb_path_exists(s, '$.licensed_stop_ids[*] ? (@.type() != "number" || @ <= 0)') AND
        s - ARRAY['licensed_stop_ids','max_cameras_per_stop','max_controllers_per_stop','legacy_camera_bindings'] = '{}') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid signed stop policy';
    END IF;
    ids := ARRAY(SELECT jsonb_array_elements_text(s->'licensed_stop_ids')::int);
    IF cardinality(ids) <> (SELECT count(*) FROM public.bus_stops WHERE id = ANY(ids)) THEN
        RAISE EXCEPTION 'Licensed stop inventory mismatch';
    END IF;
    IF EXISTS (SELECT FROM public.cameras WHERE module='stops' AND bus_stop_id=ANY(ids) GROUP BY bus_stop_id HAVING count(*)>4) THEN
        RAISE EXCEPTION 'Stop camera limit exceeded';
    END IF;
    UPDATE stop_license.policy SET scope=s,expires_at=expiry,digest=credential_digest,revision=revision+1;
END $$;

CREATE OR REPLACE FUNCTION stop_license.guard_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE p stop_license.policy; destination int;
BEGIN
    IF TG_TABLE_NAME='cameras' THEN
        IF NEW.module IS DISTINCT FROM 'stops' THEN
            IF TG_OP='INSERT' THEN RETURN NULL; END IF;
            IF OLD.module IS DISTINCT FROM 'stops' THEN RETURN NULL; END IF;
        END IF;
        destination := NEW.bus_stop_id;
    ELSIF TG_TABLE_NAME='stop_controller_credentials' THEN
        destination := NEW.bus_stop_id;
    ELSE
        IF NOT (coalesce(NEW.has_controller,false) OR nullif(btrim(NEW.ip_address),'') IS NOT NULL) THEN
            IF TG_OP='INSERT' THEN RETURN NULL; END IF;
            IF NOT (coalesce(OLD.has_controller,false) OR nullif(btrim(OLD.ip_address),'') IS NOT NULL) THEN RETURN NULL; END IF;
        END IF;
        destination := NEW.id;
    END IF;
    -- Serialize inventory writes with rotation, including repeatable-read transactions.
    UPDATE stop_license.policy SET revision=revision+1 WHERE singleton RETURNING * INTO STRICT p;
    IF p.scope IS NULL THEN RETURN NULL; END IF;
    IF TG_OP='UPDATE' THEN
        IF TG_TABLE_NAME='cameras' THEN
            IF OLD.module='stops' AND NOT (p.scope->'licensed_stop_ids' @> jsonb_build_array(OLD.bus_stop_id)) THEN
                RAISE EXCEPTION 'Camera outside licensed stops';
            END IF;
            IF NEW.module IS DISTINCT FROM 'stops' THEN RETURN NULL; END IF;
        ELSIF TG_TABLE_NAME='stop_controller_credentials' THEN
            IF NOT (p.scope->'licensed_stop_ids' @> jsonb_build_array(OLD.bus_stop_id)) THEN RAISE EXCEPTION 'Controller outside licensed stops'; END IF;
        ELSIF NOT (p.scope->'licensed_stop_ids' @> jsonb_build_array(OLD.id)) THEN
            RAISE EXCEPTION 'Controller outside licensed stops';
        END IF;
    END IF;
    IF clock_timestamp() >= p.expires_at THEN RAISE EXCEPTION 'Stop license expired'; END IF;
    IF NOT (p.scope->'licensed_stop_ids' @> jsonb_build_array(destination)) THEN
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
-- Install after the controller credential schema so its writes cannot bypass scope.
DROP TRIGGER IF EXISTS signed_stop_credentials_guard ON public.stop_controller_credentials;
CREATE TRIGGER signed_stop_credentials_guard AFTER INSERT OR UPDATE ON public.stop_controller_credentials
 FOR EACH ROW EXECUTE FUNCTION stop_license.guard_assignment();
-- Fingerprint only; never grant inventory writers access to the policy table.
CREATE OR REPLACE FUNCTION public.stop_scope_digest() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT digest FROM stop_license.policy WHERE singleton $$;
REVOKE ALL ON FUNCTION public.stop_scope_digest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stop_scope_digest() TO service_role;
-- Browser roles retain inventory/history columns, never stream locators. The
-- authenticated camera route joins only permitted rows to service-side URLs.
-- Convert existing table-level read privileges to inventory-column privileges;
-- do not grant a formerly unprivileged role new access. Supabase service_role
-- must already have its own grant (never rely on an inherited PUBLIC grant).
DO $$
DECLARE reader text; readers text[]; cols text;
BEGIN
    SELECT string_agg(quote_ident(attname), ',') INTO cols FROM pg_attribute
     WHERE attrelid='public.cameras'::regclass AND attnum>0 AND NOT attisdropped
       AND attname IN ('id','camera_index','bus_stop_id','module','name','description','lat','lng',
                       'fov_angle','fov_direction','fov_distance','created_at','updated_at');
    SELECT ARRAY(SELECT r FROM unnest(ARRAY['anon','authenticated']) r WHERE has_table_privilege(r,'public.cameras','SELECT')) INTO readers;
    REVOKE SELECT ON public.cameras FROM PUBLIC;
    FOREACH reader IN ARRAY readers LOOP
        EXECUTE format('REVOKE SELECT ON public.cameras FROM %I', reader);
        EXECUTE format('GRANT SELECT (%s) ON public.cameras TO %I',cols,reader);
    END LOOP;
END $$;
REVOKE SELECT (rtsp_url,hls_url,status) ON public.cameras FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
    IF EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated']) r
               WHERE has_column_privilege(r,'public.cameras','rtsp_url','SELECT') OR has_column_privilege(r,'public.cameras','hls_url','SELECT') OR has_column_privilege(r,'public.cameras','status','SELECT')) THEN
        RAISE EXCEPTION 'Inherited stream URL read privilege: review camera grants';
    END IF;
END $$;

-- Restrictive (AND), never a replacement for existing module/tenant RLS. Only
-- current-state tables: outage, measurement and event history keep their policies.
CREATE OR REPLACE FUNCTION public.stop_live_allowed(stop_id integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT scope IS NULL OR (expires_at > now() AND scope->'licensed_stop_ids' @> jsonb_build_array(stop_id))
 FROM stop_license.policy WHERE singleton
$$;
REVOKE ALL ON FUNCTION public.stop_live_allowed(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.stop_live_allowed(integer) TO anon, authenticated;
ALTER TABLE public.stop_sensor_states ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stop_live_scope ON public.stop_sensor_states;
CREATE POLICY stop_live_scope ON public.stop_sensor_states AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING (public.stop_live_allowed(bus_stop_id));
ALTER TABLE public.equipment_state ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stop_live_scope ON public.equipment_state;
CREATE POLICY stop_live_scope ON public.equipment_state AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING (public.stop_live_allowed(CASE WHEN equipment_type='controller' THEN equipment_id ELSE bus_stop_id END));
NOTIFY pgrst, 'reload schema';
COMMIT;
