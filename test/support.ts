import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { AppModule } from '../src/app.module.js';
import { TokenService } from '../src/auth/token.service.js';
import type { AppConfig } from '../src/config.js';
import { PrismaService } from '../src/prisma.service.js';
import { TenantDb } from '../src/tenancy/tenant-db.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set (see .env.example)`);
  return value;
}

/** Connection as the restricted application role. */
export const APP_URL = requireEnv('TEST_DATABASE_URL');
/** Connection as the schema owner; used only to build and inspect fixtures. */
export const OWNER_URL = requireEnv('TEST_MIGRATION_DATABASE_URL');
export const JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return { databaseUrl: APP_URL, jwtSecret: JWT_SECRET, devLogin: true, port: 0, ...overrides };
}

export interface TestApp {
  app: INestApplication;
  db: TenantDb;
  prisma: PrismaService;
  token(userId: string, tenantId: string): Promise<string>;
  close(): Promise<void>;
}

export async function createTestApp(overrides: Partial<AppConfig> = {}): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register(testConfig(overrides))],
  }).compile();
  const app = moduleRef.createNestApplication();
  app.useLogger(false);
  await app.init();
  const tokens = app.get(TokenService);
  return {
    app,
    db: app.get(TenantDb),
    prisma: app.get(PrismaService),
    token: (userId, tenantId) => tokens.sign({ userId, tenantId }),
    close: () => app.close(),
  };
}

export interface Fixture {
  tenantA: string;
  tenantB: string;
  ownerA: string;
  memberA: string;
  ownerB: string;
  projectA: string;
  projectB: string;
  taskA: string;
  taskB: string;
}

/**
 * Two tenants with identical shapes: an owner, a project and a task each,
 * plus a plain member in tenant A. Written as the owner role, which is exempt
 * from RLS, so the fixture does not depend on the code under test.
 */
export async function resetFixture(owner: pg.Pool): Promise<Fixture> {
  const f: Fixture = {
    tenantA: randomUUID(),
    tenantB: randomUUID(),
    ownerA: randomUUID(),
    memberA: randomUUID(),
    ownerB: randomUUID(),
    projectA: randomUUID(),
    projectB: randomUUID(),
    taskA: randomUUID(),
    taskB: randomUUID(),
  };
  await owner.query('TRUNCATE tenants, users CASCADE');
  await owner.query(
    `INSERT INTO tenants (id, name) VALUES ($1, 'Tenant A'), ($2, 'Tenant B')`,
    [f.tenantA, f.tenantB],
  );
  await owner.query(
    `INSERT INTO users (id, email, name) VALUES
       ($1, 'owner-a@a.test', 'Owner A'), ($2, 'member-a@a.test', 'Member A'), ($3, 'owner-b@b.test', 'Owner B')`,
    [f.ownerA, f.memberA, f.ownerB],
  );
  await owner.query(
    `INSERT INTO memberships (tenant_id, user_id, role) VALUES
       ($1, $3, 'owner'), ($1, $4, 'member'), ($2, $5, 'owner')`,
    [f.tenantA, f.tenantB, f.ownerA, f.memberA, f.ownerB],
  );
  await owner.query(
    `INSERT INTO projects (id, tenant_id, name) VALUES ($1, $3, 'Project A'), ($2, $4, 'Project B')`,
    [f.projectA, f.projectB, f.tenantA, f.tenantB],
  );
  await owner.query(
    `INSERT INTO tasks (id, tenant_id, project_id, title) VALUES
       ($1, $3, $5, 'Task A'), ($2, $4, $6, 'Task B')`,
    [f.taskA, f.taskB, f.tenantA, f.tenantB, f.projectA, f.projectB],
  );
  return f;
}
