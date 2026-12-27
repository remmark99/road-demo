-- Roll back the frontend first. Preserve existing audit rows.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE stop_license.policy IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS (SELECT FROM stop_license.policy WHERE revoked_xid IS NOT NULL) THEN
        RAISE EXCEPTION 'Pending drain';
    END IF;
END $$;
DROP FUNCTION public.change_stop_activation_audited(text,bigint,integer[],integer[],uuid,text);
DROP TRIGGER audit_membership ON stop_license.policy;
DROP FUNCTION stop_license.audit_membership();
NOTIFY pgrst,'reload schema';
COMMIT;
