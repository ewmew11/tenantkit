-- Development seed data. Runs as the owner role (bypasses RLS as table owner)
-- via `npm run db:seed`, which uses MIGRATION_DATABASE_URL from prisma.config.ts.
-- Fixed UUIDs so the README's curl examples work as written.

BEGIN;

INSERT INTO tenants (id, name) VALUES
  ('11111111-1111-4111-8111-111111111111', 'Acme'),
  ('22222222-2222-4222-8222-222222222222', 'Globex')
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, email, name) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alice@acme.test', 'Alice'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bob@acme.test', 'Bob'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'carol@globex.test', 'Carol')
ON CONFLICT (id) DO NOTHING;

INSERT INTO memberships (tenant_id, user_id, role) VALUES
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'owner'),
  ('11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'member'),
  ('22222222-2222-4222-8222-222222222222', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner')
ON CONFLICT DO NOTHING;

INSERT INTO projects (id, tenant_id, name) VALUES
  ('a0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Acme website'),
  ('b0000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'Globex launch')
ON CONFLICT (id) DO NOTHING;

COMMIT;
