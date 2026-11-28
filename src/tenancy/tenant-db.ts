import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import type { Prisma, Role } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';

export type TenantTx = Prisma.TransactionClient;

export interface TenantScope {
  tenantId: string;
  userId: string;
  role: Role;
}

interface ScopeStore {
  scope: TenantScope;
  tx: TenantTx;
}

/**
 * The only way application code reaches tenant data.
 *
 * `transaction()` opens an interactive transaction on one pooled connection
 * and runs `set_config('app.tenant_id', $1, true)` first. The `true` makes it
 * transaction-local (equivalent to SET LOCAL), so the setting is discarded on
 * COMMIT/ROLLBACK and cannot leak to the next request that borrows the same
 * connection. Every statement inside `fn` is then filtered by the RLS
 * policies, whether or not the query has a tenant WHERE clause.
 */
@Injectable()
export class TenantDb {
  private readonly storage = new AsyncLocalStorage<ScopeStore>();

  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      // Parameterised: the tenant id is never interpolated into SQL text.
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }

  /** Makes `scope` and `tx` available to everything awaited inside `fn`. */
  bind<T>(scope: TenantScope, tx: TenantTx, fn: () => Promise<T>): Promise<T> {
    return this.storage.run({ scope, tx }, fn);
  }

  /** The current request's tenant-scoped transaction client. */
  get tx(): TenantTx {
    return this.current().tx;
  }

  get scope(): TenantScope {
    return this.current().scope;
  }

  private current(): ScopeStore {
    const store = this.storage.getStore();
    if (!store) {
      throw new Error('No tenant scope: TenantDb used outside an authenticated request');
    }
    return store;
  }
}
