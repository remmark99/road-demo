-- psql only. Run as migration owner, from a private directory containing BOTH
-- headered CSVs below (header-only is fine). Do not place CSVs in the repo.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
CREATE TEMP TABLE epochs (location_id text, source_camera_index integer, bus_stop_id integer, valid_from timestamptz, valid_to timestamptz) ON COMMIT DROP;
CREATE TEMP TABLE enrollment (location_id text, source_camera_index integer, bus_stop_id integer) ON COMMIT DROP;
\copy epochs(location_id,source_camera_index,bus_stop_id,valid_from,valid_to) FROM 'epochs.csv' WITH (FORMAT csv, HEADER MATCH)
\copy enrollment(location_id,source_camera_index,bus_stop_id) FROM 'enrollment.csv' WITH (FORMAT csv, HEADER MATCH)
-- Skip only exact duplicates; a different stop/index/boundary must fail, not overwrite.
INSERT INTO heatmap_private.primary_camera_epochs (location_id,source_camera_index,bus_stop_id,valid_from,valid_to)
SELECT DISTINCT e.* FROM epochs e
WHERE NOT EXISTS (SELECT FROM heatmap_private.primary_camera_epochs h
    WHERE h.location_id = e.location_id AND h.valid_from = e.valid_from
      AND (h.source_camera_index,h.bus_stop_id,h.valid_to) = (e.source_camera_index,e.bus_stop_id,e.valid_to));
SELECT heatmap_private.enroll_primary(location_id,source_camera_index,bus_stop_id) FROM enrollment;
COMMIT;
