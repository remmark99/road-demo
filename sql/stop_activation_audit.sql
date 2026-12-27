-- Owner migration after signed_stop_scope.sql and admin_audit_log.sql, before frontend.
-- Capture actual membership, including deferred admissions by stop_activation_snapshot.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE stop_license.policy IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
    PERFORM 1 FROM stop_license.pending_batch LIMIT 0;
    PERFORM 1 FROM public.admin_audit_log LIMIT 0;
END $$;
CREATE OR REPLACE FUNCTION stop_license.audit_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
    added integer[];
    removed integer[];
    labels text;
    actor uuid := nullif(current_setting('stop_audit.actor',true),'')::uuid;
    email text := nullif(current_setting('stop_audit.email',true),'');
    operation bigint := NEW.membership_version;
    pending integer[] := '{}';
BEGIN
    added := ARRAY(SELECT unnest(NEW.active_ids) EXCEPT SELECT unnest(OLD.active_ids) ORDER BY 1);
    removed := ARRAY(SELECT unnest(OLD.active_ids) EXCEPT SELECT unnest(NEW.active_ids) ORDER BY 1);
    IF OLD.revoked_xid IS NOT NULL AND NEW.revoked_xid IS NULL THEN
        operation := OLD.membership_version;
        SELECT actor_id, actor_email INTO actor,email FROM public.admin_audit_log
          WHERE action='stop.activation' AND details->>'operation_revision'=operation::text
          ORDER BY id DESC LIMIT 1;
    ELSIF NEW.revoked_xid IS NOT NULL THEN
        pending := coalesce((SELECT ids FROM stop_license.pending_batch WHERE singleton),
                            array_remove(ARRAY[NEW.pending_id],NULL));
    END IF;
    SELECT string_agg(concat('#', i, ' ', b.name, ' ', b.address), ', ' ORDER BY i)
      INTO labels FROM unnest(added || removed) i LEFT JOIN public.bus_stops b ON b.id=i;
    INSERT INTO public.admin_audit_log
        (actor_id,actor_email,action,object_type,object_id,object_label,details,result,source)
    VALUES (
        actor,email,
        'stop.activation','stop',array_to_string(added || removed,','),labels,
        jsonb_build_object(
            'before',jsonb_build_object('active_stop_ids',OLD.active_ids,'revision',OLD.membership_version,'pending_stop_id',OLD.pending_id),
            'after',jsonb_build_object('active_stop_ids',NEW.active_ids,'revision',NEW.membership_version,'pending_stop_id',NEW.pending_id),
            'enabled',added,'disabled',removed,'operation_revision',operation,'pending_ids',pending),
        'success','db-trigger');
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION stop_license.audit_membership() FROM PUBLIC;
DROP TRIGGER IF EXISTS audit_membership ON stop_license.policy;
CREATE TRIGGER audit_membership AFTER UPDATE ON stop_license.policy
FOR EACH ROW WHEN (OLD.active_ids IS DISTINCT FROM NEW.active_ids)
EXECUTE FUNCTION stop_license.audit_membership();

-- Only the trusted API can attach the authenticated administrator to this transaction.
CREATE OR REPLACE FUNCTION public.change_stop_activation_audited(
    expected_digest text, expected_revision bigint, remove_ids integer[], add_ids integer[],
    actor_id uuid, actor_email text
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
    IF actor_id IS NULL THEN RAISE EXCEPTION 'Missing administrator'; END IF;
    PERFORM set_config('stop_audit.actor',actor_id::text,true);
    PERFORM set_config('stop_audit.email',coalesce(actor_email,''),true);
    PERFORM public.change_stop_activation_batch(expected_digest,expected_revision,remove_ids,add_ids);
    PERFORM set_config('stop_audit.actor','',true);
    PERFORM set_config('stop_audit.email','',true);
END $$;
REVOKE ALL ON FUNCTION public.change_stop_activation_audited(text,bigint,integer[],integer[],uuid,text) FROM PUBLIC,anon,authenticated;
DO $$ BEGIN
    IF to_regrole('postgres') IS NOT NULL AND current_user <> 'postgres' THEN
        REVOKE ALL ON FUNCTION public.change_stop_activation_audited(text,bigint,integer[],integer[],uuid,text) FROM postgres;
    END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.change_stop_activation_audited(text,bigint,integer[],integer[],uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
