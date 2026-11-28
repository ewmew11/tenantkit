// End-to-end through HTTP: authentication, cross-tenant access and roles.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { SignJWT } from 'jose';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, type Fixture, JWT_SECRET, OWNER_URL, resetFixture, type TestApp } from './support.js';

const key = new TextEncoder().encode(JWT_SECRET);

describe('HTTP API', () => {
  let t: TestApp;
  let owner: pg.Pool;
  let f: Fixture;
  let server: App;
  let ownerA: string;
  let memberA: string;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  before(async () => {
    owner = new pg.Pool({ connectionString: OWNER_URL });
    t = await createTestApp();
    server = t.app.getHttpServer() as App;
  });
  after(async () => {
    await t.close();
    await owner.end();
  });
  beforeEach(async () => {
    f = await resetFixture(owner);
    ownerA = await t.token(f.ownerA, f.tenantA);
    memberA = await t.token(f.memberA, f.tenantA);
  });

  describe('authentication', () => {
    it('rejects a missing or malformed Authorization header', async () => {
      await request(server).get('/projects').expect(401);
      await request(server).get('/projects').set('authorization', ownerA).expect(401);
      await request(server).get('/projects').set('authorization', 'Bearer not-a-jwt').expect(401);
    });

    it('rejects a token signed with another secret', async () => {
      const forged = await new SignJWT({ tid: f.tenantA })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(f.ownerA)
        .setIssuer('tenantkit')
        .setExpirationTime('1h')
        .sign(new TextEncoder().encode('some-other-secret-of-sufficient-length!!'));
      await request(server).get('/projects').set(auth(forged)).expect(401);
    });

    it('rejects an expired token', async () => {
      const expired = await new SignJWT({ tid: f.tenantA })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(f.ownerA)
        .setIssuer('tenantkit')
        .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
        .sign(key);
      await request(server).get('/projects').set(auth(expired)).expect(401);
    });

    it('rejects an unsigned (alg: none) token', async () => {
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const unsigned = `${b64({ alg: 'none' })}.${b64({ sub: f.ownerA, tid: f.tenantA, iss: 'tenantkit', exp })}.`;
      await request(server).get('/projects').set(auth(unsigned)).expect(401);
    });

    it('rejects a valid token for a tenant the user does not belong to', async () => {
      // Correctly signed, but owner A has no membership in tenant B.
      const token = await t.token(f.ownerA, f.tenantB);
      await request(server).get('/projects').set(auth(token)).expect(401);
    });

    it('returns the caller identity for a valid token', async () => {
      const res = await request(server).get('/me').set(auth(memberA)).expect(200);
      assert.deepEqual(res.body, {
        user: { id: f.memberA, email: 'member-a@a.test', name: 'Member A' },
        tenant: { id: f.tenantA, name: 'Tenant A' },
        role: 'member',
      });
    });

    it('dev-login issues a token only for an existing member of that tenant', async () => {
      const ok = await request(server)
        .post('/auth/dev-login')
        .send({ email: 'owner-a@a.test', tenantId: f.tenantA })
        .expect(200);
      const token = (ok.body as { token: string }).token;
      await request(server).get('/me').set(auth(token)).expect(200);

      await request(server)
        .post('/auth/dev-login')
        .send({ email: 'owner-a@a.test', tenantId: f.tenantB })
        .expect(401);
    });

    it('dev-login does not exist unless enabled', async () => {
      const prod = await createTestApp({ devLogin: false });
      try {
        await request(prod.app.getHttpServer() as App)
          .post('/auth/dev-login')
          .send({ email: 'owner-a@a.test', tenantId: f.tenantA })
          .expect(404);
      } finally {
        await prod.close();
      }
    });
  });

  describe('tenant isolation', () => {
    it('lists only the caller tenant projects', async () => {
      const res = await request(server).get('/projects').set(auth(ownerA)).expect(200);
      assert.deepEqual(
        (res.body as { id: string }[]).map((p) => p.id),
        [f.projectA],
      );
    });

    it('cannot read, update or delete another tenant project', async () => {
      await request(server).get(`/projects/${f.projectB}`).set(auth(ownerA)).expect(404);
      await request(server)
        .patch(`/projects/${f.projectB}`)
        .set(auth(ownerA))
        .send({ name: 'hijacked' })
        .expect(404);
      await request(server).delete(`/projects/${f.projectB}`).set(auth(ownerA)).expect(404);

      const row = await owner.query('SELECT name FROM projects WHERE id = $1', [f.projectB]);
      assert.deepEqual(row.rows, [{ name: 'Project B' }]);
    });

    it('cannot list, create, update or delete tasks in another tenant', async () => {
      await request(server).get(`/projects/${f.projectB}/tasks`).set(auth(ownerA)).expect(404);
      await request(server)
        .post(`/projects/${f.projectB}/tasks`)
        .set(auth(ownerA))
        .send({ title: 'smuggled' })
        .expect(404);
      await request(server)
        .patch(`/tasks/${f.taskB}`)
        .set(auth(ownerA))
        .send({ done: true })
        .expect(404);
      await request(server).delete(`/tasks/${f.taskB}`).set(auth(ownerA)).expect(404);

      const rows = await owner.query('SELECT id, title, done FROM tasks WHERE tenant_id = $1', [f.tenantB]);
      assert.deepEqual(rows.rows, [{ id: f.taskB, title: 'Task B', done: false }]);
    });

    it('creates rows in the caller tenant without the client supplying it', async () => {
      const res = await request(server)
        .post('/projects')
        .set(auth(ownerA))
        .send({ name: 'New', tenantId: f.tenantB })
        .expect(201);
      assert.equal((res.body as { tenantId: string }).tenantId, f.tenantA);
    });
  });

  describe('roles', () => {
    it('members can read projects but not create, rename or delete them', async () => {
      await request(server).get(`/projects/${f.projectA}`).set(auth(memberA)).expect(200);
      await request(server).post('/projects').set(auth(memberA)).send({ name: 'x' }).expect(403);
      await request(server)
        .patch(`/projects/${f.projectA}`)
        .set(auth(memberA))
        .send({ name: 'x' })
        .expect(403);
      await request(server).delete(`/projects/${f.projectA}`).set(auth(memberA)).expect(403);
    });

    it('members can create and update tasks but not delete them', async () => {
      const created = await request(server)
        .post(`/projects/${f.projectA}/tasks`)
        .set(auth(memberA))
        .send({ title: 'Write tests' })
        .expect(201);
      const id = (created.body as { id: string }).id;

      const updated = await request(server)
        .patch(`/tasks/${id}`)
        .set(auth(memberA))
        .send({ done: true })
        .expect(200);
      assert.equal((updated.body as { done: boolean }).done, true);

      await request(server).delete(`/tasks/${id}`).set(auth(memberA)).expect(403);
    });

    it('owners can manage projects and tasks', async () => {
      const created = await request(server)
        .post('/projects')
        .set(auth(ownerA))
        .send({ name: 'Roadmap' })
        .expect(201);
      const id = (created.body as { id: string }).id;
      await request(server).patch(`/projects/${id}`).set(auth(ownerA)).send({ name: 'Roadmap 2' }).expect(200);
      await request(server).delete(`/tasks/${f.taskA}`).set(auth(ownerA)).expect(204);
      await request(server).delete(`/projects/${id}`).set(auth(ownerA)).expect(204);
      await request(server).get(`/projects/${id}`).set(auth(ownerA)).expect(404);
    });

    it('reads the role from the database, so a demotion applies to existing tokens', async () => {
      await request(server).post('/projects').set(auth(ownerA)).send({ name: 'a' }).expect(201);
      await owner.query(`UPDATE memberships SET role = 'member' WHERE user_id = $1`, [f.ownerA]);
      await request(server).post('/projects').set(auth(ownerA)).send({ name: 'b' }).expect(403);

      await owner.query('DELETE FROM memberships WHERE user_id = $1', [f.ownerA]);
      await request(server).get('/projects').set(auth(ownerA)).expect(401);
    });
  });

  describe('validation', () => {
    it('rejects bad input and malformed ids with 400', async () => {
      await request(server).post('/projects').set(auth(ownerA)).send({ name: '' }).expect(400);
      await request(server).patch(`/tasks/${f.taskA}`).set(auth(ownerA)).send({}).expect(400);
      await request(server).get('/projects/not-a-uuid').set(auth(ownerA)).expect(400);
    });
  });

  describe('timestamps', () => {
    // Guards the TimeZone=UTC pin in PrismaService: on a non-UTC server,
    // @prisma/adapter-pg would otherwise shift timestamptz by the zone offset.
    it('round-trips created_at correctly whatever the server TimeZone is', async () => {
      const res = await request(server).post('/projects').set(auth(ownerA)).send({ name: 'Clock check' }).expect(201);
      const body = res.body as { id: string; createdAt: string };
      const apiMs = Date.parse(body.createdAt);
      const { rows } = await owner.query<{ ms: string }>(
        'select (extract(epoch from created_at) * 1000)::bigint::text as ms from projects where id = $1',
        [body.id],
      );
      assert.ok(Math.abs(apiMs - Date.now()) < 60_000, `API createdAt ${body.createdAt} is far from now`);
      assert.ok(Math.abs(apiMs - Number(rows[0]?.ms)) < 1_000, 'API and SQL disagree on created_at');
    });
  });
});
