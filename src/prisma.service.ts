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
    // Pin the session to UTC. @prisma/adapter-pg shifts timestamptz values by
    // the server's TimeZone offset when it is not UTC, so a Postgres started
    // in, say, Asia/Bangkok would store and read times 7 hours off.
    super({
      adapter: new PrismaPg({ connectionString: config.databaseUrl, options: '-c TimeZone=UTC' }),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
