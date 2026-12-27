-- Site data only. Coordinates represent the monument, not camera mounts.
-- Keep operators' edits on rerun. Abort the whole statement on an index collision.
DO $$
DECLARE
    view_row record;
    existing public.cameras%ROWTYPE;
    url text;
BEGIN
    LOCK TABLE public.cameras IN SHARE ROW EXCLUSIVE MODE;
    FOR view_row IN SELECT * FROM (VALUES
        (300001, 'Огонь и стела', 'Gagarina_30_4pod_2'),
        (300002, 'Площадь', 'Gagarina_30_4pod'),
        (300003, 'Боковой обзор', 'Gagarina_30_6pod')
    ) AS views(idx, label, stream)
    LOOP
        url := 'https://flussonic.tele-plus.ru/' || view_row.stream || '/index.m3u8';
        SELECT * INTO existing FROM public.cameras WHERE camera_index = view_row.idx;
        IF FOUND THEN
            IF existing.module IS DISTINCT FROM 'memorials' OR existing.hls_url IS DISTINCT FROM url
               OR existing.bus_stop_id IS NOT NULL THEN
                RAISE EXCEPTION 'Camera index % already in use', view_row.idx;
            END IF;
            CONTINUE;
        END IF;
        IF EXISTS (SELECT FROM public.cameras WHERE hls_url = url) THEN
            RAISE EXCEPTION 'Camera % is already registered at another index', view_row.idx;
        END IF;
        INSERT INTO public.cameras (camera_index, module, name, description, lat, lng, hls_url)
        VALUES (view_row.idx, 'memorials', view_row.label, 'Сургут, сквер «Мемориал Славы»',
                61.237757, 73.395287, url);
    END LOOP;
END $$;
