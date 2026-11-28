import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { TenantDb } from '../tenancy/tenant-db.js';
import { Public } from './decorators.js';
import { TokenService } from './token.service.js';

const devLoginSchema = z.object({
  email: z.email(),
  tenantId: z.uuid(),
});

@Controller()
export class AuthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: TenantDb,
    private readonly tokens: TokenService,
  ) {}

  /**
   * Development stand-in for a real identity provider: issues a token for an
   * existing member without a password. Disabled unless AUTH_DEV_LOGIN=true.
   */
  @Public()
  @Post('auth/dev-login')
  @HttpCode(200)
  async devLogin(
    @Body({ schema: devLoginSchema }) body: z.infer<typeof devLoginSchema>,
  ): Promise<{ token: string }> {
    if (!this.config.devLogin) throw new NotFoundException();

    // No tenant filter in the query: RLS only exposes this tenant's members.
    const membership = await this.db.transaction(body.tenantId, (tx) =>
      tx.membership.findFirst({ where: { user: { email: body.email } }, select: { userId: true } }),
    );
    if (!membership) throw new UnauthorizedException('Unknown member');

    return { token: await this.tokens.sign({ userId: membership.userId, tenantId: body.tenantId }) };
  }

  @Get('me')
  async me(): Promise<{ user: { id: string; email: string; name: string }; tenant: { id: string; name: string }; role: string }> {
    const { tx, scope } = this.db;
    const [user, tenant] = await Promise.all([
      tx.user.findUniqueOrThrow({ where: { id: scope.userId }, select: { id: true, email: true, name: true } }),
      tx.tenant.findUniqueOrThrow({ where: { id: scope.tenantId }, select: { id: true, name: true } }),
    ]);
    return { user, tenant, role: scope.role };
  }
}
