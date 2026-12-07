#!/bin/sh
# Run as a non-root user with initdb, pg_ctl and psql on PATH.
# No connection to an existing database: private socket, no TCP listener.
set -eu
root=$(mktemp -d)
trap 'pg_ctl -D "$root/db" -m immediate stop >/dev/null 2>&1 || :; rm -rf "$root"' EXIT
unset PGHOSTADDR PGSERVICE PGOPTIONS
export PGHOST="$root" PGUSER=test153 PGDATABASE=postgres
initdb -D "$root/db" -U "$PGUSER" -A trust >/dev/null
pg_ctl -D "$root/db" -o "-k '$root' -c listen_addresses=''" -l "$root/log" start >/dev/null
sql() { psql -X -v ON_ERROR_STOP=1 "$@"; }
migration="$(dirname "$0")/../sql/notification_deliveries_user_index.psql"
sql <<'SQL'
CREATE TABLE parents(id uuid primary key);
CREATE TABLE notification_deliveries(event_id int primary key, user_id uuid not null references parents on delete cascade);
INSERT INTO parents SELECT md5(i::text)::uuid FROM generate_series(1,10000) i;
INSERT INTO notification_deliveries SELECT i,md5((1+i%10000)::text)::uuid FROM generate_series(1,200000) i;
ANALYZE;
SQL
cascade() {
 sql <<'SQL'
BEGIN;
EXPLAIN (ANALYZE, BUFFERS) DELETE FROM parents WHERE id=md5('1')::uuid;
DO $$ BEGIN IF EXISTS (SELECT FROM notification_deliveries WHERE user_id=md5('1')::uuid) THEN RAISE EXCEPTION 'cascade failed'; END IF; END $$;
ROLLBACK;
SQL
}
cascade
sql -f "$migration"
oid=$(sql -Atc "select 'notification_deliveries_user_id_idx'::regclass::oid")
sql -f "$migration"
test "$oid" = "$(sql -Atc "select 'notification_deliveries_user_id_idx'::regclass::oid")"
plan=$(sql -Atc "explain delete from notification_deliveries where user_id=md5('1')::uuid")
printf '%s\n' "$plan"
case "$plan" in *notification_deliveries_user_id_idx*) ;; *) exit 1;; esac
cascade
test "$(sql -Atc 'select count(*) from notification_deliveries')" = 200000
sql -c 'alter index notification_deliveries_user_id_idx rename to existing_equivalent'
sql -f "$migration"
test "$(sql -Atc "select to_regclass('notification_deliveries_user_id_idx') is null")" = t
sql -c 'drop index existing_equivalent; create index notification_deliveries_user_id_idx on notification_deliveries(user_id) where event_id<100'
if sql -f "$migration"; then printf 'Accepted a partial name collision\n' >&2; exit 1; fi
printf 'PASS: concurrent build, planner, cascade, repeat, equivalent and collision\n'
