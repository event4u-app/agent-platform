#!/bin/sh
# Takes every open job once and records which container ran it.
until pg_isready -q; do sleep 1; done
while true; do
  psql -qtAX -c "update api.jobs set runs = runs + 1, done_by = '$HOSTNAME', done_at = now() where done_at is null" >/dev/null 2>&1
  sleep 1
done
