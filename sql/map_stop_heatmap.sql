BEGIN;

CREATE OR REPLACE FUNCTION public.map_stop_alert_heatmap(
    p_from timestamptz, p_to timestamptz, p_types text[]
) RETURNS TABLE(bus_stop_id integer, alert_count bigint, by_type jsonb, max_severity double precision)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    -- Match ALERT_CATEGORIES.bus_stop_monitoring when no explicit filter is supplied.
    types text[] := CASE WHEN cardinality(p_types) > 0 THEN p_types ELSE
        ARRAY['smoking','lying_person','abandoned_object','dogs_without_people','bin_full','vandalism'] END;
BEGIN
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
    IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
       OR p_to <= p_from OR p_to - p_from > interval '336 hours' THEN
        RAISE EXCEPTION 'Heatmap interval must be positive and at most 336 hours' USING ERRCODE = '22023';
    END IF;

    RETURN QUERY
    -- Aggregate the time slice before parsing IDs; validation runs once per location.
    WITH locations AS (
        SELECT ltrim(split_part(w.location_id, '-', 1), '0') AS prefix,
               sum(coalesce(w.person_count_avg, 0)) AS people, max(w.person_count_max) AS peak, count(*) AS windows
        FROM public.busyness_windows w
        WHERE w.window_start >= p_from AND w.window_start < p_to
        GROUP BY w.location_id
    ), stops AS (
        SELECT CASE WHEN prefix ~ '^[0-9]{1,10}$' THEN prefix::bigint END AS id, people, peak, windows
        FROM locations
    )
    SELECT id::integer, sum(people)::double precision / sum(windows)::double precision,
           greatest(0, max(peak)), sum(windows)::bigint
    FROM stops WHERE id BETWEEN 1 AND 2147483647 GROUP BY id;
END;
$$;

REVOKE ALL ON FUNCTION public.map_stop_occupancy_heatmap(timestamptz,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.map_stop_occupancy_heatmap(timestamptz,timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
