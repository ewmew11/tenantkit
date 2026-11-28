import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env on its own. Node can.
try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment (CI).
}

// Migrations connect as the schema owner. The application never does; it uses
// DATABASE_URL, which points at a role without ownership or BYPASSRLS.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env['MIGRATION_DATABASE_URL'] ?? '',
  },
});
