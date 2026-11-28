import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';
import { APP_CONFIG, type AppConfig } from './config.js';

/**
 * The single Prisma client, connected as the restricted application role.
 *
 * Do not query through this directly from request handlers: outside a
 * transaction that has set app.tenant_id, RLS returns no tenant rows at all.
 * Use TenantDb instead.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
