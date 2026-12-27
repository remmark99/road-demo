-- Owner migration after signed_stop_scope.sql and admin_audit_log.sql, before frontend.
-- Capture actual membership, including deferred admissions by stop_activation_snapshot.
BEGIN;
CREATE OR REPLACE FUNCTION stop_license.audit_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
    added integer[];
    removed integer[];
    labels text;
BEGIN
    added := ARRAY(SELECT unnest(NEW.active_ids) EXCEPT SELECT unnest(OLD.active_ids) ORDER BY 1);
    removed := ARRAY(SELECT unnest(OLD.active_ids) EXCEPT SELECT unnest(NEW.active_ids) ORDER BY 1);
    SELECT string_agg(concat('#', i, ' ', b.name, ' ', b.address), ', ' ORDER BY i)
      INTO labels FROM unnest(added || removed) i LEFT JOIN public.bus_stops b ON b.id=i;
    INSERT INTO public.admin_audit_log
        (actor_id,actor_email,action,object_type,object_id,object_label,details,result,source)
    VALUES (
        nullif(current_setting('stop_audit.actor',true),'')::uuid,
        nullif(current_setting('stop_audit.email',true),''),
        'stop.activation','stop',array_to_string(added || removed,','),labels,
        jsonb_build_object(
            'before',jsonb_build_object('active_stop_ids',OLD.active_ids,'revision',OLD.membership_version,'pending_stop_id',OLD.pending_id),
            'after',jsonb_build_object('active_stop_ids',NEW.active_ids,'revision',NEW.membership_version,'pending_stop_id',NEW.pending_id),
            'enabled',added,'disabled',removed),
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
    expected_digest text, expected_revision bigint, remove_id integer, add_id integer,
    actor_id uuid, actor_email text
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
    IF actor_id IS NULL THEN RAISE EXCEPTION 'Missing administrator'; END IF;
    PERFORM set_config('stop_audit.actor',actor_id::text,true);
    PERFORM set_config('stop_audit.email',coalesce(actor_email,''),true);
    PERFORM public.change_stop_activation(expected_digest,expected_revision,remove_id,add_id);
    PERFORM set_config('stop_audit.actor','',true);
    PERFORM set_config('stop_audit.email','',true);
END $$;
REVOKE ALL ON FUNCTION public.change_stop_activation_audited(text,bigint,integer,integer,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.change_stop_activation_audited(text,bigint,integer,integer,uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
