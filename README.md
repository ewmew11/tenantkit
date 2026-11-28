# tenantkit

A multi-tenant SaaS API starter built on NestJS, Prisma 7 and Postgres row-level security (RLS).

Tenant isolation is enforced by the database, not by application `WHERE` clauses. If a handler forgets to filter by tenant, Postgres still returns only the caller's rows. The test suite checks this directly.

## How isolation works

### Two database roles

`db/bootstrap.sql` creates two roles:

| Role | Used by | RLS applies? |
| --- | --- | --- |
| `tenantkit_owner` | `prisma migrate deploy` and the seed script | No. It owns the tables, and table owners skip RLS. |
| `tenantkit_app` | The API (`DATABASE_URL`) | Yes. It is `NOSUPERUSER`, `NOBYPASSRLS` and owns nothing. |

The API never connects as the owner. The migration grants `tenantkit_app` only what it needs:

- `SELECT` on `tenants`, `users` and `memberships`. The API cannot write to them.
- `SELECT`, `INSERT` and `DELETE` on `projects` and `tasks`.
- Column-level `UPDATE` on `projects.name`, `tasks.title` and `tasks.done`. `id` and `tenant_id` can never be rewritten, even apart from the policies.

Because the role owns nothing, it cannot run `ALTER TABLE ... DISABLE ROW LEVEL SECURITY`. If it runs `SET row_security = off`, its queries on these tables fail with an error and do not bypass the policies. `test/rls.test.ts` checks both cases.

### Policies

The migration `prisma/migrations/20261128213558_init/migration.sql` defines one function:

```sql
CREATE FUNCTION app_current_tenant() RETURNS uuid
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;
```

Every tenant-owned table has a policy of this form:

```sql
CREATE POLICY tenant_isolation ON "projects"
    USING ("tenant_id" = app_current_tenant())
    WITH CHECK ("tenant_id" = app_current_tenant());
```

- `USING` filters `SELECT`, `UPDATE` and `DELETE`. `WITH CHECK` rejects an `INSERT` or `UPDATE` that would put a row in another tenant.
- `tenant_id` defaults to `app_current_tenant()`, so inserts never pass a tenant id. The application code does not mention `tenant_id` at all.
- `tenants` is visible only to itself. `users` are global, but a tenant sees only users who have a membership in it.
- `tasks` has a composite foreign key `(project_id, tenant_id) -> projects(id, tenant_id)`, so a task cannot point at another tenant's project.
- **If no tenant is set, nothing is visible.** An unset or empty `app.tenant_id` yields `NULL`, and `tenant_id = NULL` matches no rows.

### One transaction per request

`src/tenancy/tenant-scope.interceptor.ts` wraps each authenticated request in a single Prisma interactive transaction (`TenantDb.transaction` in `src/tenancy/tenant-db.ts`). The transaction:

1. Runs `SELECT set_config('app.tenant_id', $1, true)` with the tenant id from the token, passed as a bind parameter.
2. Loads the caller's membership. This query is itself subject to RLS, which is why it runs inside the transaction and not in a guard.
3. Checks the route's `@Roles([...])` against the role **read from the database**, not from the token. A demotion or removal applies to tokens already issued.
4. Runs the handler. Handlers get the transaction client from `TenantDb.tx`, which is passed through `AsyncLocalStorage`.

Use `TenantDb`, not `PrismaService`, for tenant data. Outside a scoped transaction, RLS returns no tenant rows.

### Roles

| Action | `member` | `owner` |
| --- | --- | --- |
| Read projects and tasks | yes | yes |
| Create and update tasks | yes | yes |
| Delete tasks | no | yes |
| Create, rename and delete projects | no | yes |

Another tenant's row looks the same as a missing one. Reads return 404, and update or delete returns 404 (Prisma `P2025`). The API never confirms that another tenant's id exists.

## `SET LOCAL` and connection pooling

The tenant setting is **transaction-local**. The third argument of `set_config(..., true)` is equivalent to `SET LOCAL`. On `COMMIT` or `ROLLBACK`, Postgres discards it. This is what makes connection pooling safe: the next request that borrows the same connection starts with no tenant and sees nothing until it sets its own. `test/rls.test.ts` checks this in two ways: it reuses a connection after `COMMIT` and confirms it sees nothing, and it runs 40 concurrent transactions that alternate between two tenants.

A session-level `SET app.tenant_id` would stay on the connection after the request and leak into whichever request used it next. Do not use it.

The trade-offs:

- **Every request holds one connection for its whole duration, inside a transaction.** Throughput is bounded by pool size. Slow handlers, or handlers waiting on external HTTP calls, hold a connection and keep a transaction open. Keep external calls out of the request transaction, or move that work to a job.
- **Statements inside a request run one at a time.** They share a single connection. `Promise.all` on `tx` gives no database parallelism.
- **There is a per-request overhead** of `BEGIN`, `set_config`, the membership lookup and `COMMIT`. These are a few cheap round trips, but they occur on every request, including reads.
- **PgBouncer and other external poolers:** use **transaction** pooling mode, which is compatible because the setting lives and dies with the transaction. Session pooling also works. Statement pooling does **not** work, because it breaks multi-statement transactions. Never set the tenant outside a transaction.
- **Long transactions** (for example, big exports) hold back vacuum and can hit Prisma's interactive transaction timeout (5s by default). Run them as a background job with their own `TenantDb.transaction(tenantId, ...)` call and an explicit timeout.
- **Work outside a request**, such as jobs, scripts and webhooks, gets no tenant automatically. Call `TenantDb.transaction(tenantId, fn)` yourself. Cross-tenant admin work should use a separate, deliberately privileged role, never `tenantkit_app`.

## Quickstart

Requirements: Node.js 24 or newer and PostgreSQL 18 (`initdb`, `pg_ctl` and `psql` on `PATH`). The steps below run a throwaway cluster in `./.pgdata` on port 55432, which matches `.env.example`. `.pgdata/` is git-ignored.

```sh
npm ci
cp .env.example .env

# Throwaway local Postgres. TZ=UTC: see "Known issues" below.
TZ=UTC initdb -D .pgdata -U postgres --auth=trust
pg_ctl -D .pgdata -o "-p 55432" -l .pgdata/postgres.log -w start

# Roles and databases (as the superuser), then schema and seed (as the owner).
psql -h localhost -p 55432 -U postgres -v ON_ERROR_STOP=1 -f db/bootstrap.sql
npm run db:migrate
npm run db:seed

npm run build
npm start
```

In a second terminal, log in as Bob, a `member` of Acme. `POST /auth/dev-login` is enabled by `AUTH_DEV_LOGIN=true` in `.env` and is a development stand-in for a real identity provider.

```sh
TOKEN=$(curl -s -X POST localhost:3000/auth/dev-login \
  -H 'content-type: application/json' \
  -d '{"email":"bob@acme.test","tenantId":"11111111-1111-4111-8111-111111111111"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')

curl -s localhost:3000/me -H "authorization: Bearer $TOKEN"
curl -s localhost:3000/projects -H "authorization: Bearer $TOKEN"   # only "Acme website"

# Globex's project: 404, not 403. Its existence is not revealed.
curl -s localhost:3000/projects/b0000000-0000-4000-8000-000000000001 -H "authorization: Bearer $TOKEN"

# Members cannot create projects (403) but can add tasks.
curl -s -X POST localhost:3000/projects -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"name":"New"}'
curl -s -X POST localhost:3000/projects/a0000000-0000-4000-8000-000000000001/tasks \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"title":"Write copy"}'
```

The seeded logins are `alice@acme.test` (Acme owner), `bob@acme.test` (Acme member) and `carol@globex.test` (Globex owner, tenant `22222222-2222-4222-8222-222222222222`).

### Tests

The tests run against `tenantkit_test`, which `bootstrap.sql` already created, and they truncate its tables. Migrate it once, then run the checks:

```sh
MIGRATION_DATABASE_URL=postgresql://tenantkit_owner:tenantkit_owner@localhost:55432/tenantkit_test \
  npx prisma migrate deploy

npm run typecheck
npm run lint
npm test
```

CI (`.github/workflows/ci.yml`) runs the same steps against a `postgres:18` service container.

### Stopping

```sh
pg_ctl -D .pgdata stop
rm -rf .pgdata
```

## API

All routes except `POST /auth/dev-login` need `Authorization: Bearer <token>`. Tokens are HS256 JWTs signed with `JWT_SECRET`, carrying `sub` (user) and `tid` (tenant), and they expire after one hour.

| Method | Path | Role |
| --- | --- | --- |
| `POST` | `/auth/dev-login` | public, only when `AUTH_DEV_LOGIN=true` |
| `GET` | `/me` | any member |
| `GET` | `/projects`, `/projects/:id` | any member |
| `POST` / `PATCH` / `DELETE` | `/projects`, `/projects/:id` | owner |
| `GET` / `POST` | `/projects/:projectId/tasks` | any member |
| `PATCH` | `/tasks/:id` | any member |
| `DELETE` | `/tasks/:id` | owner |

## Configuration

See `.env.example`. The API reads `DATABASE_URL`, `JWT_SECRET` (at least 32 characters), `AUTH_DEV_LOGIN` and `PORT`. Prisma CLI commands read `MIGRATION_DATABASE_URL`. The passwords in `bootstrap.sql` and `.env.example` are development defaults. Leave `AUTH_DEV_LOGIN` unset in any deployed environment.

## Known issues

- **Use a Postgres server in UTC.** When the server's `TimeZone` is not UTC, Prisma through `@prisma/adapter-pg` shifts `timestamptz` values by the zone offset: rows written by the API are stored offset from the true time, and rows written in SQL read back offset. Homebrew's `initdb` takes the machine's zone by default, which is why the quickstart sets `TZ=UTC`. The official Docker image and CI already use UTC.

## License

MIT
