#!/bin/sh
# Runs once, when the PostgreSQL data volume is first created, as the custodian (POSTGRES_USER, the owner).
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE referral_app LOGIN PASSWORD '${APP_DB_PASSWORD}';
SQL
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -f /schema/schema.sql
