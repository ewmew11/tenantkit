// Database-level isolation. These tests go below the HTTP layer and issue
// queries that deliberately omit any tenant filter, to show that isolation
// does not depend on the application remembering to add one.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import pg from 'pg';
import { APP_URL, createTestApp, type Fixture, OWNER_URL, resetFixture, type TestApp } from './support.js';

describe('row-level security', () => {
  let t: TestApp;
  let owner: pg.Pool;
  let f: Fixture;

  before(async () => {
    owner = new pg.Pool({ connectionString: OWNER_URL });
    t = await createTestApp();
  });
  after(async () => {
    await t.close();
    await owner.end();
  });
  beforeEach(async () => {
    f = await resetFixture(owner);
  });

  it('connects as a role that is not superuser, BYPASSRLS or table owner', async () => {
    const [role] = await t.prisma.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean; owns: bigint }[]>`
      SELECT r.rolsuper, r.rolbypassrls,
             (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user) AS owns
      FROM pg_roles r WHERE r.rolname = current_user`;
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false, owns: 0n });
  });

  it('a raw unfiltered SELECT returns only the scoped tenant rows', async () => {
    const rows = await t.db.transaction(f.tenantA, (tx) =>
      tx.$queryRaw<{ id: string; tenant_id: string }[]>`SELECT id, tenant_id FROM projects`,
    );
    assert.deepEqual(rows, [{ id: f.projectA, tenant_id: f.tenantA }]);

    const tasks = await t.db.transaction(f.tenantB, (tx) =>
      tx.$queryRaw<{ id: string }[]>`SELECT id FROM tasks`,
    );
    assert.deepEqual(tasks, [{ id: f.taskB }]);
  });

  it('Prisma queries without a where clause are scoped too', async () => {
    const result = await t.db.transaction(f.tenantA, async (tx) => ({
      tenants: (await tx.tenant.findMany()).map((r) => r.id),
      projects: (await tx.project.findMany()).map((r) => r.id),
      tasks: (await tx.task.findMany()).map((r) => r.id),
      users: (await tx.user.findMany({ orderBy: { email: 'asc' } })).map((r) => r.id),
    }));
    assert.deepEqual(result, {
      tenants: [f.tenantA],
      projects: [f.projectA],
      tasks: [f.taskA],
      // Users are global rows, but only members of tenant A are visible.
      users: [f.memberA, f.ownerA],
    });
  });

  it('sees no tenant rows at all when no tenant is set', async () => {
    assert.deepEqual(await t.prisma.project.findMany(), []);
    assert.deepEqual(await t.prisma.$queryRaw`SELECT * FROM tasks`, []);
  });

  it('unfiltered UPDATE and DELETE only touch the scoped tenant', async () => {
    const counts = await t.db.transaction(f.tenantA, async (tx) => ({
      updated: await tx.$executeRaw`UPDATE tasks SET done = true`,
      deleted: await tx.project.deleteMany(),
    }));
    assert.deepEqual(counts, { updated: 1, deleted: { count: 1 } });

    const remaining = await owner.query<{ id: string; done: boolean }>(
      'SELECT t.id, t.done FROM tasks t JOIN projects p ON p.id = t.project_id',
    );
    assert.deepEqual(remaining.rows, [{ id: f.taskB, done: false }]);
  });

  it('rejects inserting a row for another tenant', async () => {
    await assert.rejects(
      t.db.transaction(f.tenantA, (tx) =>
        tx.$executeRaw`INSERT INTO projects (tenant_id, name) VALUES (${f.tenantB}::uuid, 'smuggled')`,
      ),
      /row-level security/,
    );
  });

  it('rejects a task that points at another tenant project', async () => {
    // tenant_id defaults to tenant A; the composite FK (project_id, tenant_id)
    // cannot match project B.
    await assert.rejects(
      t.db.transaction(f.tenantA, (tx) =>
        tx.$executeRaw`INSERT INTO tasks (project_id, title) VALUES (${f.projectB}::uuid, 'x')`,
      ),
      /foreign key/,
    );
  });

  it('cannot rewrite tenant_id, disable RLS or switch row_security off', async () => {
    const client = new pg.Client({ connectionString: APP_URL });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantA]);
      await assert.rejects(
        client.query('UPDATE projects SET tenant_id = $1', [f.tenantB]),
        /permission denied/,
      );
      await client.query('ROLLBACK');

      await assert.rejects(
        client.query('ALTER TABLE projects DISABLE ROW LEVEL SECURITY'),
        /must be owner/,
      );

      // With row_security off, Postgres errors instead of silently bypassing.
      await client.query('SET row_security = off');
      await assert.rejects(client.query('SELECT * FROM projects'), /row-level security/);
    } finally {
      await client.end();
    }
  });

  it('does not leak the tenant setting to the next transaction on a pooled connection', async () => {
    const client = new pg.Client({ connectionString: APP_URL });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantA]);
      const inside = await client.query('SELECT id FROM projects');
      await client.query('COMMIT');
      const afterCommit = await client.query('SELECT id FROM projects');

      assert.equal(inside.rowCount, 1);
      assert.equal(afterCommit.rowCount, 0);
    } finally {
      await client.end();
    }
  });

  it('keeps concurrent transactions for different tenants apart', async () => {
    const runs = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? f.tenantA : f.tenantB));
    const results = await Promise.all(
      runs.map((tenantId) =>
        t.db.transaction(tenantId, async (tx) => {
          // Yield inside the transaction so other runs interleave with this one.
          await tx.$executeRaw`SELECT pg_sleep(0.005)`;
          return { tenantId, rows: await tx.$queryRaw<{ tenant_id: string }[]>`SELECT tenant_id FROM projects` };
        }),
      ),
    );
    for (const { tenantId, rows } of results) {
      assert.deepEqual(rows, [{ tenant_id: tenantId }]);
    }
  });
});
