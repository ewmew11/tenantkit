-- The tenant for the current transaction, taken from the `app.tenant_id`
-- setting that the API sets with set_config(..., is_local => true).
-- Unset (or reset to '' after a previous transaction on the same pooled
-- connection) yields NULL, and `tenant_id = NULL` matches nothing: fail closed.
CREATE FUNCTION app_current_tenant() RETURNS uuid
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('owner', 'member');

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "tenant_id" UUID NOT NULL DEFAULT app_current_tenant(),
    "user_id" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("tenant_id","user_id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL DEFAULT app_current_tenant(),
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL DEFAULT app_current_tenant(),
    "project_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "memberships_user_id_idx" ON "memberships"("user_id");

-- CreateIndex
CREATE INDEX "projects_tenant_id_created_at_idx" ON "projects"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "projects_id_tenant_id_key" ON "projects"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "tasks_tenant_id_project_id_created_at_idx" ON "tasks"("tenant_id", "project_id", "created_at");

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_tenant_id_fkey" FOREIGN KEY ("project_id", "tenant_id") REFERENCES "projects"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Row-level security
--
-- The owner role (which ran this migration) owns these tables and is exempt
-- from RLS. The application connects as tenantkit_app, which is neither owner
-- nor BYPASSRLS, so these policies apply to every statement it runs.
-- ---------------------------------------------------------------------------

ALTER TABLE "tenants"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "users"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "projects"    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tasks"       ENABLE ROW LEVEL SECURITY;

-- A tenant sees only itself.
CREATE POLICY tenant_isolation ON "tenants"
    USING ("id" = app_current_tenant());

-- Users are global, but a tenant only sees users who are its members.
CREATE POLICY member_visibility ON "users"
    FOR SELECT
    USING (EXISTS (
        SELECT 1 FROM "memberships" m
        WHERE m."user_id" = "users"."id"
          AND m."tenant_id" = app_current_tenant()
    ));

-- USING filters reads, updates and deletes; WITH CHECK rejects writes that
-- would create or move a row into another tenant.
CREATE POLICY tenant_isolation ON "memberships"
    USING ("tenant_id" = app_current_tenant())
    WITH CHECK ("tenant_id" = app_current_tenant());

CREATE POLICY tenant_isolation ON "projects"
    USING ("tenant_id" = app_current_tenant())
    WITH CHECK ("tenant_id" = app_current_tenant());

CREATE POLICY tenant_isolation ON "tasks"
    USING ("tenant_id" = app_current_tenant())
    WITH CHECK ("tenant_id" = app_current_tenant());

-- Least-privilege grants for the application role. Tenants, users and
-- memberships are read-only to the API (managed by the owner / seed). For
-- projects and tasks, UPDATE is granted per column so tenant_id and id can
-- never be rewritten, independently of the policies above.
GRANT USAGE ON SCHEMA public TO tenantkit_app;
GRANT SELECT ON "tenants", "users", "memberships" TO tenantkit_app;
GRANT SELECT, INSERT, DELETE ON "projects", "tasks" TO tenantkit_app;
GRANT UPDATE ("name") ON "projects" TO tenantkit_app;
GRANT UPDATE ("title", "done") ON "tasks" TO tenantkit_app;
