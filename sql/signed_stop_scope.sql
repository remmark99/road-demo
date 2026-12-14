-- Customer inventory DB, owner only. Until installation there is no active membership.
BEGIN;
CREATE SCHEMA IF NOT EXISTS stop_license;
REVOKE ALL ON SCHEMA stop_license FROM PUBLIC;
CREATE TABLE IF NOT EXISTS stop_license.policy (
    singleton boolean PRIMARY KEY CHECK (singleton), expires_at timestamptz, digest text,
    revision bigint NOT NULL DEFAULT 0
);
INSERT INTO stop_license.policy(singleton) VALUES (true) ON CONFLICT DO NOTHING;

-- Selection is local, not part of the signed grant. membership_version is
-- independent of the DML serialization counter (ordinary inventory writes).
ALTER TABLE stop_license.policy
    ADD COLUMN IF NOT EXISTS max_active_stops integer CHECK (max_active_stops > 0),
    ADD COLUMN IF NOT EXISTS active_ids integer[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS membership_version bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS credential_id text,
    ADD COLUMN IF NOT EXISTS pending_id integer,
    ADD COLUMN IF NOT EXISTS revoked_xid xid8,
    ADD COLUMN IF NOT EXISTS admit_after timestamptz;

-- Never translate an old credential into a new entitlement. Under a maintenance
-- pause, invalidate only its projection; leave all customer inventory untouched.
DROP FUNCTION IF EXISTS public.stop_scope_digest();
DROP FUNCTION IF EXISTS stop_license.activate(jsonb,timestamptz,text);
DROP FUNCTION IF EXISTS stop_license.install_quota(jsonb,timestamptz,text,text,integer[]);
UPDATE stop_license.policy SET active_ids='{}', credential_id=NULL, digest=NULL, expires_at=NULL,
    pending_id=NULL, revoked_xid=NULL, admit_after=NULL, membership_version=membership_version+1
    WHERE max_active_stops IS NULL AND digest IS NOT NULL;
ALTER TABLE stop_license.policy DROP COLUMN IF EXISTS scope;

CREATE OR REPLACE FUNCTION stop_license.check_selection(ids integer[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF ids IS NULL OR cardinality(ids) <> (SELECT count(*) FROM public.bus_stops WHERE id=ANY(ids))
       OR EXISTS (SELECT FROM unnest(ids) i WHERE i<=0 OR i IS NULL) THEN
        RAISE EXCEPTION 'Stop inventory mismatch';
    END IF;
    IF EXISTS (SELECT FROM public.cameras WHERE module='stops' AND bus_stop_id=ANY(ids)
               GROUP BY bus_stop_id HAVING count(*)>4) THEN RAISE EXCEPTION 'Stop camera limit exceeded'; END IF;
END $$;

CREATE OR REPLACE FUNCTION stop_license.install_quota(capacity integer, expiry timestamptz, credential_digest text, license_id text, ids integer[])
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    LOCK TABLE public.bus_stops, public.cameras IN SHARE ROW EXCLUSIVE MODE;
    IF (expiry>clock_timestamp() AND credential_digest ~ '^[0-9a-f]{64}$' AND length(license_id)>0 AND
        capacity > 0) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid signed quota';
    END IF;
    IF cardinality(ids)>capacity THEN RAISE EXCEPTION 'Stop quota limit exceeded'; END IF;
    PERFORM stop_license.check_selection(ids);
    UPDATE stop_license.policy SET max_active_stops=capacity, digest=credential_digest, expires_at=expiry, credential_id=license_id,
        active_ids=ids, membership_version=membership_version+1, revision=revision+1
        WHERE singleton AND max_active_stops IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Existing policy: seed only a fresh installation'; END IF;
END $$;
REVOKE ALL ON FUNCTION stop_license.install_quota(integer,timestamptz,text,text,integer[]), stop_license.check_selection(integer[]) FROM PUBLIC;

-- Advance only after the revocation transaction is observable by another
-- transaction. Starting a lease timer before COMMIT is unsafe for slow writers.
CREATE OR REPLACE FUNCTION public.stop_activation_snapshot() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p stop_license.policy;
BEGIN
    SELECT * INTO STRICT p FROM stop_license.policy WHERE singleton;
    IF p.revoked_xid IS NOT NULL THEN
        SELECT * INTO STRICT p FROM stop_license.policy WHERE singleton FOR UPDATE;
        IF p.revoked_xid IS NOT NULL AND p.revoked_xid <> pg_current_xact_id() THEN
            IF p.admit_after IS NULL THEN
                UPDATE stop_license.policy SET admit_after=clock_timestamp()+interval '30 seconds' WHERE singleton RETURNING * INTO p;
            ELSIF clock_timestamp()>=p.admit_after THEN
                UPDATE stop_license.policy SET active_ids=CASE WHEN pending_id IS NULL THEN active_ids ELSE array_append(active_ids,pending_id) END,
                    membership_version=membership_version+1, pending_id=NULL, revoked_xid=NULL, admit_after=NULL WHERE singleton RETURNING * INTO p;
            END IF;
        END IF;
    END IF;
    IF p.max_active_stops IS NULL OR NOT (p.expires_at>clock_timestamp()) THEN RAISE EXCEPTION 'No valid stop quota'; END IF;
    RETURN jsonb_build_object('license_id',p.credential_id,'digest',p.digest,'revision',p.membership_version,
        'active_stop_ids',p.active_ids,'draining',p.revoked_xid IS NOT NULL,'pending_stop_id',p.pending_id);
END $$;

CREATE OR REPLACE FUNCTION public.change_stop_activation(expected_digest text, expected_revision bigint, remove_id integer, add_id integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p stop_license.policy;
BEGIN
    SELECT * INTO STRICT p FROM stop_license.policy WHERE singleton FOR UPDATE;
    IF p.max_active_stops IS NULL OR expected_digest IS DISTINCT FROM p.digest OR clock_timestamp()>=p.expires_at THEN
        RAISE EXCEPTION 'Stop policy mismatch or expired'; END IF;
    IF expected_revision IS DISTINCT FROM p.membership_version THEN RAISE EXCEPTION 'Stale selection'; END IF;
    IF p.revoked_xid IS NOT NULL THEN RAISE EXCEPTION 'Pending drain'; END IF;
    IF remove_id IS NULL AND add_id IS NULL OR remove_id IS NOT NULL AND NOT(remove_id=ANY(p.active_ids)) OR add_id=ANY(p.active_ids) THEN
        RAISE EXCEPTION 'Invalid selection change'; END IF;
    IF add_id IS NOT NULL THEN
        PERFORM stop_license.check_selection(ARRAY[add_id]);
        IF remove_id IS NULL AND cardinality(p.active_ids)>=p.max_active_stops THEN RAISE EXCEPTION 'Stop quota limit exceeded'; END IF;
    END IF;
    UPDATE stop_license.policy SET active_ids=CASE WHEN remove_id IS NULL THEN array_append(active_ids,add_id) ELSE array_remove(active_ids,remove_id) END,
        pending_id=CASE WHEN remove_id IS NOT NULL THEN add_id END, revoked_xid=CASE WHEN remove_id IS NOT NULL THEN pg_current_xact_id() END,
        membership_version=membership_version+1 WHERE singleton;
END $$;
REVOKE ALL ON FUNCTION public.stop_activation_snapshot(), public.change_stop_activation(text,bigint,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.stop_activation_snapshot(), public.change_stop_activation(text,bigint,integer,integer) TO service_role;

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
    IF p.max_active_stops IS NULL THEN RAISE EXCEPTION 'No installed stop license'; END IF;
    IF TG_OP='UPDATE' THEN
        IF TG_TABLE_NAME='cameras' THEN
            IF OLD.module='stops' AND (OLD.bus_stop_id=ANY(p.active_ids)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Camera outside licensed stops';
            END IF;
            IF NEW.module IS DISTINCT FROM 'stops' THEN RETURN NULL; END IF;
        ELSIF TG_TABLE_NAME='stop_controller_credentials' THEN
            IF (OLD.bus_stop_id=ANY(p.active_ids)) IS NOT TRUE THEN RAISE EXCEPTION 'Controller outside licensed stops'; END IF;
        ELSIF (OLD.id=ANY(p.active_ids)) IS NOT TRUE THEN
            RAISE EXCEPTION 'Controller outside licensed stops';
        END IF;
    END IF;
    IF clock_timestamp() >= p.expires_at THEN RAISE EXCEPTION 'Stop license expired'; END IF;
    IF (destination=ANY(p.active_ids)) IS NOT TRUE THEN
        RAISE EXCEPTION 'Camera/controller assignment outside licensed stops';
    END IF;
    IF TG_TABLE_NAME='cameras' AND (SELECT count(*) FROM public.cameras WHERE module='stops' AND bus_stop_id=destination)>4 THEN
        RAISE EXCEPTION 'Stop camera limit exceeded';
    END IF;
    -- Controller is one scalar slot per bus_stops primary key, not one per credential or IP.
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION stop_license.guard_assignment() FROM PUBLIC;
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
 SELECT max_active_stops IS NOT NULL AND expires_at > statement_timestamp() AND stop_id=ANY(active_ids)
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
