-- Durable open-door episode state, idempotent observation RPC, and feed sorting view (1-150).
BEGIN;

CREATE TABLE IF NOT EXISTS public.door_camera_state (
  camera_index INTEGER PRIMARY KEY,
  active_alert_id UUID REFERENCES public.alerts(id) ON DELETE SET NULL,
  open_count INTEGER NOT NULL DEFAULT 0,
  clear_count INTEGER NOT NULL DEFAULT 0,
  open_started_at TIMESTAMPTZ,
  open_image_url TEXT,
  clear_started_at TIMESTAMPTZ,
  clear_image_url TEXT,
  last_observed_at TIMESTAMPTZ
);

ALTER TABLE public.door_camera_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.door_camera_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.door_camera_state TO service_role;

CREATE OR REPLACE FUNCTION public.record_door_observation(
  p_camera_index INTEGER,
  p_observed_at TIMESTAMPTZ,
  p_door_open BOOLEAN,
  p_image_url TEXT DEFAULT NULL,
  p_current_temp_c DOUBLE PRECISION DEFAULT NULL,
  p_temp_drop_delta_c DOUBLE PRECISION DEFAULT NULL,
  p_metadata JSONB DEFAULT '{}'::jsonb,
  p_source_description TEXT DEFAULT NULL,
  p_open_observations INTEGER DEFAULT 2,
  p_clear_observations INTEGER DEFAULT 2
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_state public.door_camera_state%ROWTYPE;
  v_alert_id UUID;
  v_episode JSONB;
  v_open_cnt INTEGER;
  v_clear_cnt INTEGER;
  v_open_at TIMESTAMPTZ;
  v_open_url TEXT;
  v_clear_at TIMESTAMPTZ;
  v_clear_url TEXT;
  v_prev_min DOUBLE PRECISION;
  v_new_min DOUBLE PRECISION;
  v_cur_temp DOUBLE PRECISION;
BEGIN
  IF p_camera_index IS NULL OR p_observed_at IS NULL OR NOT isfinite(p_observed_at)
     OR p_observed_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'Invalid door observation';
  END IF;

  INSERT INTO public.door_camera_state (camera_index)
  VALUES (p_camera_index)
  ON CONFLICT (camera_index) DO NOTHING;

  SELECT * INTO v_state
  FROM public.door_camera_state
  WHERE camera_index = p_camera_index
  FOR UPDATE;

  IF v_state.last_observed_at IS NOT NULL AND p_observed_at <= v_state.last_observed_at THEN
    RETURN jsonb_build_object('action', 'ignored', 'alert_id', v_state.active_alert_id);
  END IF;

  v_alert_id := v_state.active_alert_id;
  IF v_alert_id IS NOT NULL THEN
    SELECT metadata->'door_episode' INTO v_episode
    FROM public.alerts
    WHERE id = v_alert_id AND alert_type = 'open_door' AND metadata->>'episode_schema' = 'door_episode_v1'
    FOR UPDATE;
    IF v_episode IS NULL OR v_episode->>'status' <> 'open' THEN
      v_alert_id := NULL;
    END IF;
  END IF;

  -- Case 1: No active open-door episode yet
  IF v_alert_id IS NULL THEN
    IF p_door_open IS NOT TRUE THEN
      UPDATE public.door_camera_state
      SET active_alert_id = NULL, open_count = 0, clear_count = 0,
          open_started_at = NULL, open_image_url = NULL,
          clear_started_at = NULL, clear_image_url = NULL,
          last_observed_at = p_observed_at
      WHERE camera_index = p_camera_index;
      RETURN jsonb_build_object('action', 'clear', 'alert_id', NULL);
    END IF;

    IF nullif(btrim(p_image_url), '') IS NULL THEN
      RETURN jsonb_build_object('action', 'ignored', 'alert_id', NULL);
    END IF;

    v_open_cnt := COALESCE(v_state.open_count, 0) + 1;
    v_open_at := CASE WHEN v_open_cnt = 1 OR v_state.open_started_at IS NULL THEN p_observed_at ELSE v_state.open_started_at END;
    v_open_url := CASE WHEN v_open_cnt = 1 OR v_state.open_image_url IS NULL THEN p_image_url ELSE v_state.open_image_url END;

    IF v_open_cnt < GREATEST(1, p_open_observations) THEN
      UPDATE public.door_camera_state
      SET open_count = v_open_cnt, open_started_at = v_open_at, open_image_url = v_open_url,
          clear_count = 0, last_observed_at = p_observed_at
      WHERE camera_index = p_camera_index;
      RETURN jsonb_build_object('action', 'pending_open', 'open_count', v_open_cnt);
    END IF;

    INSERT INTO public.alerts (
      module_name, alert_type, severity, message, metadata,
      timestamp, video_timestamp, source_video, clip_path, camera_index
    ) VALUES (
      'stops', 'open_door', 0.88, 'Зафиксирована открытая дверь',
      COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
        'episode_schema', 'door_episode_v1',
        'door_episode', jsonb_build_object(
          'status', 'open',
          'started_at', v_open_at,
          'last_seen_at', p_observed_at,
          'ended_at', NULL,
          'observation_count', v_open_cnt,
          'first_image_url', v_open_url,
          'first_image_at', v_open_at,
          'closed_image_url', NULL,
          'closed_image_at', NULL,
          'current_temp_c', p_current_temp_c,
          'min_temp_c', p_current_temp_c,
          'temp_drop_delta_c', p_temp_drop_delta_c
        )
      ),
      v_open_at, extract(epoch FROM v_open_at), p_source_description, v_open_url, p_camera_index
    ) RETURNING id INTO v_alert_id;

    UPDATE public.door_camera_state
    SET active_alert_id = v_alert_id, open_count = 0, clear_count = 0,
        open_started_at = NULL, open_image_url = NULL,
        clear_started_at = NULL, clear_image_url = NULL,
        last_observed_at = p_observed_at
    WHERE camera_index = p_camera_index;

    RETURN jsonb_build_object('action', 'opened', 'alert_id', v_alert_id);
  END IF;

  -- Case 2: Active episode exists
  v_prev_min := CASE WHEN jsonb_typeof(v_episode->'min_temp_c') = 'number' THEN (v_episode->>'min_temp_c')::double precision ELSE NULL END;
  v_cur_temp := COALESCE(p_current_temp_c, CASE WHEN jsonb_typeof(v_episode->'current_temp_c') = 'number' THEN (v_episode->>'current_temp_c')::double precision ELSE NULL END);
  IF p_current_temp_c IS NOT NULL AND v_prev_min IS NOT NULL THEN
    v_new_min := LEAST(v_prev_min, p_current_temp_c);
  ELSE
    v_new_min := COALESCE(v_prev_min, p_current_temp_c);
  END IF;

  IF p_door_open IS TRUE THEN
    v_episode := v_episode || jsonb_build_object(
      'last_seen_at', p_observed_at,
      'observation_count', COALESCE((v_episode->>'observation_count')::integer, 1) + 1,
      'current_temp_c', v_cur_temp,
      'min_temp_c', v_new_min
    );
    IF p_temp_drop_delta_c IS NOT NULL AND jsonb_typeof(v_episode->'temp_drop_delta_c') <> 'number' THEN
      v_episode := v_episode || jsonb_build_object('temp_drop_delta_c', p_temp_drop_delta_c);
    END IF;
    UPDATE public.alerts
    SET metadata = metadata || jsonb_build_object('door_episode', v_episode)
    WHERE id = v_alert_id;

    UPDATE public.door_camera_state
    SET clear_count = 0, clear_started_at = NULL, clear_image_url = NULL,
        last_observed_at = p_observed_at
    WHERE camera_index = p_camera_index;

    RETURN jsonb_build_object('action', 'updated', 'alert_id', v_alert_id);
  END IF;

  -- Door observed closed
  v_clear_cnt := COALESCE(v_state.clear_count, 0) + 1;
  IF v_clear_cnt = 1 THEN
    IF nullif(btrim(p_image_url), '') IS NULL THEN
      RETURN jsonb_build_object('action', 'ignored', 'alert_id', v_alert_id);
    END IF;
    v_clear_at := p_observed_at;
    v_clear_url := p_image_url;
  ELSE
    v_clear_at := COALESCE(v_state.clear_started_at, p_observed_at);
    v_clear_url := COALESCE(v_state.clear_image_url, p_image_url);
  END IF;

  IF v_clear_cnt < GREATEST(1, p_clear_observations) THEN
    UPDATE public.alerts
    SET metadata = metadata || jsonb_build_object(
      'door_episode', v_episode || jsonb_build_object('current_temp_c', v_cur_temp)
    )
    WHERE id = v_alert_id;

    UPDATE public.door_camera_state
    SET clear_count = v_clear_cnt, clear_started_at = v_clear_at, clear_image_url = v_clear_url,
        last_observed_at = p_observed_at
    WHERE camera_index = p_camera_index;

    RETURN jsonb_build_object('action', 'pending_close', 'alert_id', v_alert_id, 'clear_count', v_clear_cnt);
  END IF;

  v_episode := v_episode || jsonb_build_object(
    'status', 'closed',
    'ended_at', v_clear_at,
    'closed_image_url', v_clear_url,
    'closed_image_at', v_clear_at,
    'current_temp_c', v_cur_temp
  );

  UPDATE public.alerts
  SET metadata = metadata || jsonb_build_object('door_episode', v_episode)
  WHERE id = v_alert_id;

  UPDATE public.door_camera_state
  SET active_alert_id = NULL, open_count = 0, clear_count = 0,
      open_started_at = NULL, open_image_url = NULL,
      clear_started_at = NULL, clear_image_url = NULL,
      last_observed_at = p_observed_at
  WHERE camera_index = p_camera_index;

  RETURN jsonb_build_object('action', 'closed', 'alert_id', v_alert_id);
END;
$$;

REVOKE ALL ON FUNCTION public.record_door_observation(
  INTEGER, TIMESTAMPTZ, BOOLEAN, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, JSONB, TEXT, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_door_observation(
  INTEGER, TIMESTAMPTZ, BOOLEAN, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, JSONB, TEXT, INTEGER, INTEGER
) TO service_role;

CREATE OR REPLACE VIEW public.alerts_with_bin_episodes AS
SELECT
  alerts.id,
  alerts.module_name,
  alerts.alert_type,
  alerts.severity,
  alerts.message,
  alerts.metadata,
  alerts."timestamp",
  alerts.video_timestamp,
  alerts.source_video,
  alerts.clip_path,
  alerts.created_at,
  alerts.camera_index,
  COALESCE(
    (alerts.alert_type = 'bin_full'::text
      AND (alerts.metadata ->> 'episode_schema'::text) = 'bin_episode_v1'::text
      AND ((alerts.metadata -> 'bin_episode'::text) ->> 'status'::text) = 'open'::text)
    OR
    (alerts.alert_type = 'open_door'::text
      AND (alerts.metadata ->> 'episode_schema'::text) = 'door_episode_v1'::text
      AND ((alerts.metadata -> 'door_episode'::text) ->> 'status'::text) = 'open'::text),
    false
  ) AS bin_episode_active
FROM public.alerts;

NOTIFY pgrst, 'reload schema';

COMMIT;
