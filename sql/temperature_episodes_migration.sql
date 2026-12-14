-- Apply before the poller. Existing alerts are historical; never infer a start or end from them.
BEGIN;
ALTER TABLE public.controller_alerts ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT '{}';
CREATE TABLE IF NOT EXISTS public.temperature_episodes (
  alert_id text NOT NULL UNIQUE,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bus_stop_id integer NOT NULL REFERENCES public.bus_stops(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('low','high')),
  started_at timestamptz NOT NULL, confirmed_at timestamptz NOT NULL,
  start_value double precision NOT NULL, ended_at timestamptz, end_value double precision,
  CHECK (started_at <= confirmed_at AND confirmed_at <= ended_at),
  CHECK ((ended_at IS NULL) = (end_value IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS temperature_one_open ON public.temperature_episodes(bus_stop_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS temperature_stop_time ON public.temperature_episodes(bus_stop_id,confirmed_at);
CREATE TABLE IF NOT EXISTS public.temperature_episode_state (
  bus_stop_id integer PRIMARY KEY REFERENCES public.bus_stops(id) ON DELETE CASCADE,
  last_at timestamptz, candidate text, since timestamptz, first_value double precision
);
ALTER TABLE public.temperature_episodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.temperature_episode_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.temperature_episodes,public.temperature_episode_state FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.temperature_episodes,public.temperature_episode_state TO service_role;

DROP POLICY IF EXISTS temperature_episode_read ON public.temperature_episodes;
CREATE POLICY temperature_episode_read
  ON public.temperature_episodes
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.profiles AS profile
       WHERE profile.id = auth.uid()
         AND (
           profile.role = 'admin'
           OR coalesce(to_jsonb(profile.modules), '[]'::jsonb) ? 'stops'
         )
    )
  );

GRANT SELECT ON public.temperature_episodes TO authenticated;

-- The worker computes all three possible verdicts with its existing classify() function.
-- Select the applicable hysteresis verdict under the stop lock, not from a stale client cache.
CREATE OR REPLACE FUNCTION public.record_temperature_observations(
  p_at timestamptz, p_minutes integer, p_gap_seconds double precision, p_rows jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  obs record; s public.temperature_episode_state%ROWTYPE; e public.temperature_episodes%ROWTYPE;
  aid public.controller_alerts.id%TYPE;
  verdict text; result jsonb := '{}';
BEGIN
  IF p_at IS NULL OR NOT isfinite(p_at) OR p_at > now()+interval '1 minute'
     OR p_minutes IS NULL OR p_minutes NOT BETWEEN 0 AND 1440
     OR p_gap_seconds IS NULL OR NOT (p_gap_seconds > 0 AND p_gap_seconds < 'Infinity'::float8)
     OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid temperature batch'; END IF;
  FOR obs IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(id integer,address integer,value float8,
      normal text,low text,high text,low_message text,high_message text) ORDER BY id LOOP
    INSERT INTO public.temperature_episode_state(bus_stop_id) VALUES(obs.id) ON CONFLICT DO NOTHING;
    SELECT * INTO STRICT s FROM public.temperature_episode_state WHERE bus_stop_id=obs.id FOR UPDATE;
    SELECT * INTO e FROM public.temperature_episodes WHERE bus_stop_id=obs.id AND ended_at IS NULL;
    IF s.last_at IS NULL OR p_at > s.last_at THEN
      verdict := CASE e.direction WHEN 'low' THEN obs.low WHEN 'high' THEN obs.high ELSE obs.normal END;
      IF verdict IS NOT NULL AND (verdict NOT IN ('normal','low','high') OR obs.value IS NULL
         OR NOT (obs.value > '-Infinity'::float8 AND obs.value < 'Infinity'::float8)) THEN
        RAISE EXCEPTION 'Invalid temperature observation';
      END IF;
      IF verdict IS NOT NULL AND e.id IS NOT NULL AND verdict <> e.direction THEN
        UPDATE public.temperature_episodes SET ended_at=p_at,end_value=obs.value WHERE id=e.id RETURNING * INTO e;
        aid := e.alert_id;
        UPDATE public.controller_alerts SET metadata=coalesce(metadata,'{}') || jsonb_build_object(
          'temperature_episode', (to_jsonb(e) - 'alert_id') || jsonb_build_object('status','closed')) WHERE id=aid;
        e.direction := NULL;
      END IF;
      IF verdict IS NULL OR verdict='normal' OR verdict=e.direction THEN
        s.candidate := NULL; s.since := NULL; s.first_value := NULL;
      ELSE
        IF verdict IS DISTINCT FROM s.candidate OR p_at-s.last_at > make_interval(secs=>p_gap_seconds) THEN
          s.candidate := verdict; s.since := p_at; s.first_value := obs.value;
        END IF;
        IF p_at-s.since >= make_interval(mins=>p_minutes) THEN
          -- Let controller_alerts generate its native key (as for glass episodes).
          e := ROW(NULL,gen_random_uuid(),obs.id,verdict,s.since,p_at,s.first_value,NULL,NULL);
          INSERT INTO public.controller_alerts(metadata,module_name,bus_stop_id,element,address,category,value,alarm,prev_alarm,message)
            VALUES(jsonb_build_object('temperature_episode',(to_jsonb(e) - 'alert_id') || jsonb_build_object('status','open')),
              'controller',obs.id,13,obs.address,'temperature',obs.value,'critical','normal',
              CASE verdict WHEN 'low' THEN obs.low_message ELSE obs.high_message END) RETURNING id INTO aid;
          e.alert_id := aid::text;
          INSERT INTO public.temperature_episodes SELECT e.*;
          s.candidate := NULL; s.since := NULL; s.first_value := NULL;
        END IF;
      END IF;
      UPDATE public.temperature_episode_state SET last_at=p_at,candidate=s.candidate,since=s.since,
        first_value=s.first_value WHERE bus_stop_id=obs.id;
    END IF;
    result := result || jsonb_build_object(obs.id::text,coalesce(e.direction,'normal'));
  END LOOP;
  RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.record_temperature_observations(timestamptz,integer,float8,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_temperature_observations(timestamptz,integer,float8,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
