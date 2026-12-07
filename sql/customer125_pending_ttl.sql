-- Standalone migration for customer 192. Preserve dispatch fence and grants.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.cleanup_notification_history()'::regprocedure) NOT IN ('bf4a778c0408166372f7f7be9682a1e0','f4b793c7e63fe321c98ffc6482964e6b') THEN RAISE EXCEPTION 'Unexpected function definition: cleanup_notification_history()'; END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.claim_notification_deliveries(uuid,integer)'::regprocedure) NOT IN ('1cfa0ba5aedd10a52b3880427bc5dc03','519207c626c37ddf90dd35f44439a28b') THEN RAISE EXCEPTION 'Unexpected function definition: claim_notification_deliveries(uuid,integer)'; END IF;
END $$;
CREATE OR REPLACE FUNCTION public.cleanup_notification_history()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
    DELETE FROM public.notification_deliveries
    WHERE status IN ('sent', 'cancelled')
      AND updated_at < NOW() - INTERVAL '30 days';

    DELETE FROM public.notification_deliveries
    WHERE status = 'failed'
      AND updated_at < NOW() - INTERVAL '90 days';

    DELETE FROM public.notification_deliveries
    WHERE status = 'pending' AND created_at < NOW() - INTERVAL '7 days';

    DELETE FROM public.max_link_tokens
    WHERE created_at < NOW() - INTERVAL '1 day';
END;
$function$
;
CREATE OR REPLACE FUNCTION public.claim_notification_deliveries(worker_token uuid, batch_size integer DEFAULT 20)
 RETURNS SETOF notification_deliveries
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
    -- customer125 historical delivery fence
    UPDATE public.notification_deliveries AS filtered
    SET status = 'cancelled',
        lease_until = NULL,
        lease_token = NULL,
        last_error = NULL
    WHERE filtered.created_at >= '2026-11-04 09:55:25.026568+00'::timestamptz AND filtered.status = 'pending' AND filtered.created_at >= NOW() - INTERVAL '7 days'
      AND NOT EXISTS (
          SELECT 1
          FROM public.notification_preferences AS preference
          WHERE preference.user_id = filtered.user_id
            AND (
                (
                    filtered.channel = 'email'
                    AND preference.email_enabled
                    AND preference.email = filtered.recipient
                    AND (
                        preference.email_event_types IS NULL
                        OR public.notification_delivery_event_key(filtered.payload)
                            = ANY(preference.email_event_types)
                    )
                )
                OR
                (
                    filtered.channel = 'max'
                    AND preference.max_enabled
                    AND preference.max_user_id = filtered.recipient
                    AND (
                        preference.max_event_types IS NULL
                        OR public.notification_delivery_event_key(filtered.payload)
                            = ANY(preference.max_event_types)
                    )
                )
            )
      );

    UPDATE public.notification_deliveries AS exhausted
    SET status = 'failed',
        lease_until = NULL,
        lease_token = NULL,
        last_error = COALESCE(exhausted.last_error, 'Delivery lease expired after maximum attempts')
    WHERE exhausted.created_at >= '2026-11-04 09:55:25.026568+00'::timestamptz AND exhausted.attempts >= 5
      AND (
          (exhausted.status = 'pending' AND exhausted.created_at >= NOW() - INTERVAL '7 days' AND exhausted.next_attempt_at <= NOW())
          OR
          (exhausted.status = 'processing' AND exhausted.lease_until < NOW())
      );

    RETURN QUERY
    WITH candidates AS MATERIALIZED (
        SELECT delivery.id
        FROM public.notification_deliveries AS delivery
        WHERE delivery.created_at >= '2026-11-04 09:55:25.026568+00'::timestamptz AND delivery.attempts < 5
          AND (
              (delivery.status = 'pending' AND delivery.created_at >= NOW() - INTERVAL '7 days' AND delivery.next_attempt_at <= NOW())
              OR
              (delivery.status = 'processing' AND delivery.lease_until < NOW())
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_preferences AS preference
              WHERE preference.user_id = delivery.user_id
                AND (
                    (
                        delivery.channel = 'email'
                        AND preference.email_enabled
                        AND preference.email = delivery.recipient
                        AND (
                            preference.email_event_types IS NULL
                            OR public.notification_delivery_event_key(delivery.payload)
                                = ANY(preference.email_event_types)
                        )
                    )
                    OR
                    (
                        delivery.channel = 'max'
                        AND preference.max_enabled
                        AND preference.max_user_id = delivery.recipient
                        AND (
                            preference.max_event_types IS NULL
                            OR public.notification_delivery_event_key(delivery.payload)
                                = ANY(preference.max_event_types)
                        )
                    )
                )
          )
          AND NOT EXISTS (
              SELECT 1
              FROM public.notification_deliveries AS active
              WHERE active.created_at >= '2026-11-04 09:55:25.026568+00'::timestamptz AND active.channel = delivery.channel
                AND active.recipient = delivery.recipient
                AND active.status = 'processing'
                AND active.lease_until >= NOW()
          )
        ORDER BY delivery.next_attempt_at, delivery.created_at
        FOR UPDATE SKIP LOCKED
        LIMIT LEAST(GREATEST(batch_size, 1), 50) * 4
    ), serialized AS (
        SELECT DISTINCT ON (delivery.channel, delivery.recipient) delivery.id
        FROM candidates
        INNER JOIN public.notification_deliveries AS delivery USING (id)
        WHERE pg_try_advisory_xact_lock(
            hashtextextended(delivery.channel || ':' || delivery.recipient, 0)
        )
        ORDER BY delivery.channel, delivery.recipient, delivery.created_at
        LIMIT LEAST(GREATEST(batch_size, 1), 50)
    ), claimed AS (
        UPDATE public.notification_deliveries AS delivery
        SET status = 'processing',
            attempts = delivery.attempts + 1,
            lease_until = NOW() + INTERVAL '2 minutes',
            lease_token = worker_token,
            last_error = NULL
        FROM serialized
        WHERE delivery.id = serialized.id
        RETURNING delivery.*
    )
    SELECT * FROM claimed;
END;
$function$
;

COMMIT;
