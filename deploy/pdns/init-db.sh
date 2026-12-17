#!/bin/sh
# Creates the "pdns" database and applies the schema once. Safe to run on every start.
set -eu
export PGPASSWORD="$POSTGRES_PASSWORD"
PSQL="psql -h postgres -U panel -v ON_ERROR_STOP=1"
until $PSQL -d panel -c 'select 1' >/dev/null 2>&1; do sleep 1; done
if [ "$($PSQL -d panel -Atc "select 1 from pg_database where datname='pdns'")" != 1 ]; then $PSQL -d panel -c 'create database pdns'; fi
if [ "$($PSQL -d pdns -Atc "select to_regclass('public.domains') is not null")" != t ]; then $PSQL -d pdns -f /schema.sql; echo "pdns schema applied"; else echo "pdns schema already present"; fi
