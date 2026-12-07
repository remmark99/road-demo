BEGIN;

-- Additive upgrade after map_stop_heatmap.sql. Keep v1 available to older clients.
CREATE OR REPLACE FUNCTION public.map_stop_occupancy_heatmap_v2(p_from timestamptz, p_to timestamptz)
RETURNS TABLE(bus_stop_id integer, average_people double precision, peak_people integer, sample_count bigint,
              first_observed_at timestamptz, last_observed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
    IF NOT heatmap_private.can_read_stops() THEN
        RAISE EXCEPTION 'Stops module access required' USING ERRCODE = '42501';
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
       OR p_to <= p_from OR p_to - p_from > interval '336 hours' THEN
        RAISE EXCEPTION 'Heatmap interval must be positive and at most 336 hours' USING ERRCODE = '22023';
    END IF;

    RETURN QUERY
    -- Frozen snapshots win. Only omitted legacy identity permits a site-only match.
    WITH attributed AS (
        SELECT coalesce(w.source_bus_stop_id, e.bus_stop_id) AS stop_id,
               coalesce(w.person_count_avg, 0) AS people, w.person_count_max AS peak,
               w.window_start, w.window_end
        FROM public.busyness_windows w
        LEFT JOIN heatmap_private.primary_camera_epochs e
          ON w.source_bus_stop_id IS NULL AND e.location_id = w.location_id
         AND (w.source_camera_omitted OR w.source_camera_index = e.source_camera_index)
         AND w.window_start >= e.valid_from AND w.window_start < e.valid_to
         AND w.window_end BETWEEN w.window_start AND e.valid_to
        WHERE w.window_start >= p_from AND w.window_start < p_to
          AND isfinite(w.window_end) AND w.window_end >= w.window_start
    )
    SELECT a.stop_id, sum(a.people)::double precision / count(*)::double precision,
           greatest(0, max(a.peak)), count(*), min(a.window_start), max(a.window_end)
    FROM attributed a WHERE a.stop_id IS NOT NULL GROUP BY a.stop_id;
END;
$$;

REVOKE ALL ON FUNCTION public.map_stop_occupancy_heatmap_v2(timestamptz,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.map_stop_occupancy_heatmap_v2(timestamptz,timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
