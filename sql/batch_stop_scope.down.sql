-- In-place inverse. Finish the outstanding drain with ordinary snapshots first.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL search_path=pg_catalog;
LOCK TABLE stop_license.policy IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS (SELECT FROM (VALUES
        ('public.stop_activation_snapshot()'::regprocedure, '85f439057dfdf00d64545489233613a1'),
        ('public.change_stop_activation(text,bigint,integer,integer)'::regprocedure, 'b51b8917372469dda8bdfb9a16f802b0'),
        ('public.change_stop_activation_batch(text,bigint,integer[],integer[])'::regprocedure, 'a9fb5352497e1a762b191981bcf46fcc')) AS expected(fn,body_hash)
        JOIN pg_proc ON oid=fn WHERE md5(prosrc)<>body_hash OR proowner<>current_user::regrole) THEN
        RAISE EXCEPTION 'Unexpected stop-scope function body or migration owner';
    END IF;
END $$;
DO $$ BEGIN
    IF EXISTS (SELECT FROM stop_license.policy WHERE revoked_xid IS NOT NULL) OR EXISTS (SELECT FROM stop_license.pending_batch) THEN
        RAISE EXCEPTION 'Finish pending drain before inverse'; END IF;
END $$;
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
DROP FUNCTION public.change_stop_activation_batch(text,bigint,integer[],integer[]);
DROP TABLE stop_license.pending_batch;
NOTIFY pgrst, 'reload schema';
COMMIT;
