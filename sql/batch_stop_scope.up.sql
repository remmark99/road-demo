-- Incremental only; see docs/batch-stop-scope.md. No seed or policy rewrite.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL search_path=pg_catalog;
LOCK TABLE stop_license.policy IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS (SELECT FROM (VALUES
        ('public.stop_activation_snapshot()'::regprocedure, '578411e1d50c85b034f4a57c0c550d7f'),
        ('public.change_stop_activation(text,bigint,integer,integer)'::regprocedure, 'b67761a44eef7f4cb38d994406c2d88e'),
        ('stop_license.check_selection(integer[])'::regprocedure, '5fdcd7ac4ed577d783db638c2732dc5c')) AS expected(fn,body_hash)
        JOIN pg_proc ON oid=fn WHERE md5(prosrc)<>body_hash OR proowner<>current_user::regrole) THEN
        RAISE EXCEPTION 'Unexpected stop-scope function body or migration owner';
    END IF;
END $$;
DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM stop_license.policy WHERE singleton AND max_active_stops>0 AND digest IS NOT NULL) THEN
        RAISE EXCEPTION 'Already-installed quota required'; END IF;
END $$;
CREATE TABLE stop_license.pending_batch (
    singleton boolean PRIMARY KEY CHECK (singleton), ids integer[] NOT NULL CHECK (cardinality(ids)>1)
);
CREATE FUNCTION public.change_stop_activation_batch(expected_digest text, expected_revision bigint,
    remove_ids integer[], add_ids integer[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p stop_license.policy; kept integer[];
BEGIN
    SELECT * INTO STRICT p FROM stop_license.policy WHERE singleton FOR UPDATE;
    IF (p.max_active_stops > 0 AND expected_digest = p.digest AND p.expires_at > clock_timestamp()) IS NOT TRUE THEN
        RAISE EXCEPTION 'Stop policy mismatch or expired';
    END IF;
    IF expected_revision IS DISTINCT FROM p.membership_version THEN RAISE EXCEPTION 'Stale selection'; END IF;
    IF p.revoked_xid IS NOT NULL THEN RAISE EXCEPTION 'Pending drain'; END IF;
    IF remove_ids IS NULL OR add_ids IS NULL OR (cardinality(remove_ids)=0 AND cardinality(add_ids)=0)
       OR array_ndims(remove_ids)>1 OR array_ndims(add_ids)>1
       OR cardinality(remove_ids)>p.max_active_stops OR cardinality(add_ids)>p.max_active_stops THEN
        RAISE EXCEPTION 'Invalid batch size or shape';
    END IF;
    IF EXISTS (SELECT FROM unnest(remove_ids || add_ids) id GROUP BY id HAVING id IS NULL OR id<=0 OR count(*)>1)
       OR NOT remove_ids <@ p.active_ids OR add_ids && p.active_ids THEN RAISE EXCEPTION 'Invalid selection change'; END IF;
    kept := ARRAY(SELECT id FROM unnest(p.active_ids) WITH ORDINALITY AS u(id,n) WHERE NOT id=ANY(remove_ids) ORDER BY n);
    IF cardinality(kept)::bigint + cardinality(add_ids)>p.max_active_stops THEN RAISE EXCEPTION 'Stop quota limit exceeded'; END IF;
    PERFORM stop_license.check_selection(add_ids);
    IF (SELECT count(*) FROM public.bus_stops WHERE id=ANY(add_ids) AND
        -- Та же проверка, что ip_address.trim() в справочнике: пробелы ECMAScript, независимо от локали БД.
        (has_controller IS TRUE OR EXISTS (SELECT FROM public.cameras c WHERE c.bus_stop_id=bus_stops.id AND c.module='stops')
         OR ip_address COLLATE "C" ~ U&'[^\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]')) <> cardinality(add_ids) THEN
        RAISE EXCEPTION 'New stops require equipment';
    END IF;
    IF cardinality(remove_ids)>0 AND cardinality(add_ids)>1 THEN
        INSERT INTO stop_license.pending_batch(singleton,ids) VALUES (true,add_ids);
    END IF;
    UPDATE stop_license.policy SET
        active_ids=CASE WHEN cardinality(remove_ids)=0 THEN kept || add_ids ELSE kept END,
        pending_id=CASE WHEN cardinality(remove_ids)>0 AND cardinality(add_ids)=1 THEN add_ids[array_lower(add_ids,1)] END,
        revoked_xid=CASE WHEN cardinality(remove_ids)>0 THEN pg_current_xact_id() END,
        admit_after=NULL, membership_version=membership_version+1 WHERE singleton;
END $$;
-- Supabase default privileges may include named API/log-in roles, not just PUBLIC.
REVOKE ALL ON FUNCTION public.change_stop_activation_batch(text,bigint,integer[],integer[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON TABLE stop_license.pending_batch FROM PUBLIC,anon,authenticated,service_role;
DO $$ BEGIN
    IF to_regrole('postgres') IS NOT NULL AND current_user <> 'postgres' THEN
        REVOKE ALL ON FUNCTION public.change_stop_activation_batch(text,bigint,integer[],integer[]) FROM postgres;
        REVOKE ALL ON TABLE stop_license.pending_batch FROM postgres;
    END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.change_stop_activation_batch(text,bigint,integer[],integer[]) TO service_role;
DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid='public.change_stop_activation_batch(text,bigint,integer[],integer[])'::regprocedure
        AND a.grantee NOT IN (p.proowner,'service_role'::regrole)) OR EXISTS (
        SELECT FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid='stop_license.pending_batch'::regclass AND a.grantee<>c.relowner) THEN
        RAISE EXCEPTION 'Unexpected default grants';
    END IF;
END $$;
CREATE OR REPLACE FUNCTION public.change_stop_activation(expected_digest text, expected_revision bigint, remove_id integer, add_id integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    PERFORM public.change_stop_activation_batch(expected_digest, expected_revision,
        CASE WHEN remove_id IS NULL THEN '{}'::integer[] ELSE ARRAY[remove_id] END,
        CASE WHEN add_id IS NULL THEN '{}'::integer[] ELSE ARRAY[add_id] END);
END $$;

CREATE OR REPLACE FUNCTION public.stop_activation_snapshot() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p stop_license.policy; batch_ids integer[];
BEGIN
    SELECT * INTO STRICT p FROM stop_license.policy WHERE singleton;
    IF p.revoked_xid IS NOT NULL THEN
        SELECT * INTO STRICT p FROM stop_license.policy WHERE singleton FOR UPDATE;
        IF p.revoked_xid IS NOT NULL AND p.revoked_xid <> pg_current_xact_id() THEN
            IF p.admit_after IS NULL THEN
                UPDATE stop_license.policy SET admit_after=clock_timestamp()+interval '30 seconds' WHERE singleton RETURNING * INTO p;
            ELSIF clock_timestamp()>=p.admit_after THEN
                DELETE FROM stop_license.pending_batch WHERE singleton RETURNING ids INTO batch_ids;
                UPDATE stop_license.policy SET active_ids=CASE WHEN batch_ids IS NOT NULL THEN active_ids || batch_ids
                    WHEN pending_id IS NOT NULL THEN array_append(active_ids,pending_id) ELSE active_ids END,
                    membership_version=membership_version+1, pending_id=NULL, revoked_xid=NULL, admit_after=NULL WHERE singleton RETURNING * INTO p;
            END IF;
        END IF;
    END IF;
    IF p.max_active_stops IS NULL OR NOT (p.expires_at>clock_timestamp()) THEN RAISE EXCEPTION 'No valid stop quota'; END IF;
    RETURN jsonb_build_object('license_id',p.credential_id,'digest',p.digest,'revision',p.membership_version,
        'active_stop_ids',p.active_ids,'draining',p.revoked_xid IS NOT NULL,'pending_stop_id',p.pending_id);
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
