-- One-time cluster setup. Run as a superuser (or a role with CREATEROLE and
-- CREATEDB), e.g.  psql -U postgres -f db/bootstrap.sql
--
-- Two roles:
--   tenantkit_owner  owns the schema and runs migrations. As table owner it is
--                    not subject to RLS; the application never connects as it.
--   tenantkit_app    what the API connects as. Not superuser, not owner, and
--                    NOBYPASSRLS, so every query it runs goes through policies.
--
-- Passwords here are development defaults. Use real secrets anywhere else.

CREATE ROLE tenantkit_owner LOGIN CREATEDB PASSWORD 'tenantkit_owner';
CREATE ROLE tenantkit_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'tenantkit_app';

CREATE DATABASE tenantkit OWNER tenantkit_owner;
CREATE DATABASE tenantkit_test OWNER tenantkit_owner;
